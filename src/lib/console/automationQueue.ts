import type { Plan, Revision, AudioEditBuffers } from './graph';
import type { Mixer } from './render';
import { applyCurvePatch } from './pointOps';
import type { Point } from './model';

// A bounded, single-writer, single-reader path for the common case of one
// moving control. Port delivery can be deferred until after a large paint
// in WebKit. Publish the value before paint and read it at the next audio
// quantum. No blocking, retries or worklet allocation on an idle quantum.
//
// The port still carries routing, media, MIDI, transport and larger edits.
// Both ends advance an epoch on each port command. A command drains earlier
// slots first. Later slots wait for that command, even across a seek or a
// re-order. A full ring falls back to the port without losing an edit.
const slots = 32;
const fields = 9;
const maxKey = 64;
const maxPoints = 24;
const stride = fields + maxKey / 4 + maxPoints * 2;
const bytes = 8 + slots * stride * 8;

export class AutomationQueue {
  private readonly cursors: Int32Array;
  private readonly data: Float64Array;
  private readonly text: Uint16Array;
  private epoch = 0;
  constructor(readonly buffer = new SharedArrayBuffer(bytes)) {
    this.cursors = new Int32Array(buffer, 0, 2);
    this.data = new Float64Array(buffer, 8);
    this.text = new Uint16Array(buffer, 8);
  }

  barrier() {
    this.epoch++;
  }
  send(previous: Plan, change: Revision) {
    if (
      change.channels.length !== 1 ||
      change.order ||
      previous.frames !== change.frames ||
      previous.start !== change.start ||
      previous.end !== change.end ||
      previous.rate !== change.rate ||
      previous.loop !== change.loop ||
      previous.click !== change.click ||
      previous.bpm !== change.bpm ||
      previous.beats !== change.beats
    )
      return false;
    const edit = change.channels[0];
    const strip = edit.strip;
    if (!strip?.curves) return false;
    for (const k in edit) if (k !== 'id' && k !== 'strip' && k !== 'patches') return false;
    for (const k in strip) if (k !== 'curves' && k !== 'gain' && k !== 'pan') return false;
    let key: string;
    for (const k in strip.curves) {
      if (key) return false;
      key = k;
    }
    for (const k in edit.patches) {
      if (key) return false;
      key = k;
    }
    if (!key || key.length > maxKey) return false;
    const patch = edit.patches?.[key];
    const points = patch ? patch.values : strip.curves[key];
    if (!Array.isArray(points) || points.length > maxPoints) return false;
    const i = previous.channels.findIndex((c) => c.id === edit.id);
    if (i < 0) return false;
    const write = Atomics.load(this.cursors, 0);
    const next = (write + 1) % slots;
    if (next === Atomics.load(this.cursors, 1)) return false;
    const dst = this.data;
    let offset = write * stride;
    dst[offset++] = this.epoch;
    dst[offset++] = i;
    dst[offset++] = strip.gain ?? NaN;
    dst[offset++] = strip.pan ?? NaN;
    dst[offset++] = patch?.start ?? -1;
    dst[offset++] = patch?.tail ?? 0;
    dst[offset++] = patch?.held ?? NaN;
    dst[offset++] = points.length;
    dst[offset++] = key.length;
    for (let j = 0; j < key.length; j++) this.text[4 * offset + j] = key.charCodeAt(j);
    offset += maxKey / 4;
    for (const p of points) {
      dst[offset++] = p.time;
      dst[offset++] = p.value;
    }
    Atomics.store(this.cursors, 0, next);
    return true;
  }

  drain(mixer: Mixer, buffers: AudioEditBuffers) {
    let read = Atomics.load(this.cursors, 1);
    // Snapshot the high water mark. Even if the producer is very busy,
    // the worklet cannot be held in an unbounded read loop.
    const stop = Atomics.load(this.cursors, 0);
    const src = this.data;
    while (read !== stop) {
      let offset = read * stride;
      if (src[offset++] !== this.epoch) break;
      const index = src[offset++];
      const gain = src[offset++],
        pan = src[offset++];
      const start = src[offset++],
        tail = src[offset++],
        held = src[offset++];
      const count = src[offset++],
        length = src[offset++];
      const key = String.fromCharCode(...this.text.subarray(4 * offset, 4 * offset + length));
      offset += maxKey / 4;
      const values: Point[] = new Array(count);
      for (let j = 0; j < count; j++) values[j] = { time: src[offset++], value: src[offset++] };
      const plan = mixer.plan,
        channels = plan.channels.slice();
      const channel = channels[index],
        old = channel.strip;
      const points =
        start < 0
          ? values
          : applyCurvePatch(
              old.curves[key] ?? [],
              {
                start,
                tail,
                values,
                held: Number.isNaN(held) ? undefined : held,
              },
              buffers,
            );
      const strip = { ...old, curves: { ...old.curves, [key]: points } };
      if (!Number.isNaN(gain)) strip.gain = gain;
      if (!Number.isNaN(pan)) strip.pan = pan;
      channels[index] = { ...channel, strip };
      mixer.update({ ...plan, channels });
      read = (read + 1) % slots;
      Atomics.store(this.cursors, 1, read);
    }
  }
}
