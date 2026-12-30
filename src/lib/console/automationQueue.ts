import type { Plan, Revision, AudioEditBuffers } from './graph';
import type { Mixer } from './render';
import { applyCurvePatch, type CurvePatch } from './pointOps';
import type { Point } from './model';

// A bounded, single-writer, single-reader path for the common case of a
// single gesture. Port delivery can be deferred until after a large paint
// in WebKit. Publish the value before paint and read it at the next audio
// quantum. No blocking, retries or worklet allocation on an idle quantum.
//
// The port still carries routing, media, MIDI, transport and larger edits.
// Both ends advance an epoch on each port command. A command drains earlier
// slots first. Later slots wait for that command, even across a seek or a
// re-order. A full ring falls back to the port without losing an edit.
const slots = 32;
const header = 2; // epoch and number of linked channels
const channelHeader = 4; // index, gain, pan and end offset
const curveHeader = 5;
const maxKey = 64;
// A 24 KiB payload across 32 slots. One slot fits a four-axis
// move and its short Touch return, or a longer individual lane edit.
const stride = 96;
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
  // Pack all axes of an EQ drag (or another compound gesture) in the
  // same slot. The producer never publishes a partially written slot.
  private pack(offset: number, limit: number, key: string, points: Point[] | Float64Array, patch?: CurvePatch) {
    if (!key || key.length > maxKey || !Array.isArray(points)) return 0;
    const words = Math.ceil(key.length / 4);
    if (offset + curveHeader + words + points.length * 2 > limit) return 0;
    const dst = this.data;
    dst[offset++] = patch?.start ?? -1;
    dst[offset++] = patch?.tail ?? 0;
    dst[offset++] = patch?.held ?? NaN;
    dst[offset++] = points.length;
    dst[offset++] = key.length;
    for (let j = 0; j < key.length; j++) this.text[4 * offset + j] = key.charCodeAt(j);
    offset += words;
    for (const p of points) {
      dst[offset++] = p.time;
      dst[offset++] = p.value;
    }
    return offset;
  }

  send(previous: Plan, change: Revision) {
    if (
      !change.channels.length ||
      change.order ||
      previous.frames !== change.frames ||
      previous.start !== change.start ||
      previous.end !== change.end ||
      previous.rate !== change.rate ||
      previous.loop !== change.loop ||
      previous.click !== change.click ||
      previous.bpm !== change.bpm ||
      previous.tempo !== change.tempo ||
      previous.beats !== change.beats
    )
      return false;
    const write = Atomics.load(this.cursors, 0);
    const next = (write + 1) % slots;
    if (next === Atomics.load(this.cursors, 1)) return false;
    const dst = this.data;
    const base = write * stride;
    const limit = base + stride;
    let offset = base + header;
    // A linked agent gesture or a mode change on several tracks is one
    // transaction. If even the final control cannot fit, publish nothing
    // and let the ordered MessagePort deliver the complete edit.
    for (const edit of change.channels) {
      const strip = edit.strip;
      if (!strip?.curves || offset + channelHeader >= limit) return false;
      for (const k in edit) if (k !== 'id' && k !== 'strip' && k !== 'patches') return false;
      for (const k in strip) if (k !== 'curves' && k !== 'gain' && k !== 'pan') return false;
      const i = previous.channels.findIndex((c) => c.id === edit.id);
      if (i < 0) return false;
      const channel = offset;
      offset += channelHeader;
      for (const key in strip.curves) {
        offset = this.pack(offset, limit, key, strip.curves[key]);
        if (!offset) return false;
      }
      for (const key in edit.patches) {
        const patch = edit.patches[key];
        offset = this.pack(offset, limit, key, patch.values, patch);
        if (!offset) return false;
      }
      if (offset === channel + channelHeader) return false;
      dst[channel] = i;
      dst[channel + 1] = strip.gain ?? NaN;
      dst[channel + 2] = strip.pan ?? NaN;
      dst[channel + 3] = offset;
    }
    dst[base] = this.epoch;
    dst[base + 1] = change.channels.length;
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
      const plan = mixer.plan,
        channels = plan.channels.slice();
      const count = src[offset++];
      for (let n = 0; n < count; n++) {
        const index = src[offset++];
        const gain = src[offset++],
          pan = src[offset++];
        const limit = src[offset++];
        const channel = channels[index],
          old = channel.strip;
        const strip = { ...old, curves: { ...old.curves } };
        while (offset < limit) {
          const start = src[offset++],
            tail = src[offset++],
            held = src[offset++];
          const count = src[offset++],
            length = src[offset++];
          const key = String.fromCharCode(...this.text.subarray(4 * offset, 4 * offset + length));
          offset += Math.ceil(length / 4);
          const values: Point[] = new Array(count);
          for (let j = 0; j < count; j++) values[j] = { time: src[offset++], value: src[offset++] };
          strip.curves[key] =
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
        }
        if (!Number.isNaN(gain)) strip.gain = gain;
        if (!Number.isNaN(pan)) strip.pan = pan;
        channels[index] = { ...channel, strip };
      }
      mixer.update({ ...plan, channels });
      read = (read + 1) % slots;
      Atomics.store(this.cursors, 1, read);
    }
  }
}
