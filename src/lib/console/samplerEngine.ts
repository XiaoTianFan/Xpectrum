import type { InstrumentCurves, InstrumentState, MidiGesture, MidiNote } from './instrument';
import { SamplerLanes } from './samplerLanes';
import { SampleMotion } from './samplerTravel';
import { changedSpan } from './arrayEdit';
import { LaneCursor } from './lanePlayback';
import { type Point } from './model';
import {
  keyLayer,
  keyTable,
  rootKey,
  type KeyGroup,
  noteRange,
  playbackStep,
  samplerParameters,
  type SampleSource,
  type SamplerPatch,
  type SamplerKey,
} from './sampler';
import { SamplerVoice, type Zone } from './samplerVoice';

type Scheduled = { at: number; hold: number; note: MidiNote; latestEnd: number; layer?: number };
type Lane = { key: SamplerKey; points: Point[]; cursor: LaneCursor };
const frames = (t: number, rate: number) => Math.round(t * rate + 1e-5);
const ramp = 64;
// Live keys, scheduled MIDI, stopped-transport audition and mixdowns
// share the same bounded voice pool. Decoding and onset analysis have
// already finished by the time a sample reaches this processor.
export class Sampler {
  private patch: SamplerPatch;
  private source: SampleSource;
  private maps: Zone[] = [];
  private keys?: KeyGroup[];
  private liveTurns?: Uint32Array;
  private notes: MidiNote[];
  private events: Scheduled[] = [];
  private ordered = false;
  private next = 0;
  private until = NaN;
  hasLiveNotes() {
    for (let i = 0; i < this.voices.length; i++) if (this.voices[i].active && this.voices[i].live) return true;
    return false;
  }
  private voices: SamplerVoice[];
  private lanes: Lane[] = [];
  private controls = new SamplerLanes();
  private ticking = false;
  private motion = new SampleMotion();
  private prior = -1;
  private tailL = 0;
  private tailR = 0;
  private fade = 0;
  private pending = new Int32Array(32);
  constructor(private rate: number) {
    this.voices = Array.from({ length: 32 }, () => new SamplerVoice(rate));
  }
  configure(state: InstrumentState, curves: InstrumentCurves = {}) {
    const { sample, sampler, notes } = state;
    const changed = this.source !== sample;
    const positions =
      changed ||
      !this.patch ||
      this.patch.mode !== sampler.mode ||
      this.patch.mapping !== sampler.mapping ||
      this.patch.base !== sampler.base ||
      this.patch.root !== sampler.root ||
      this.patch.slices !== sampler.slices ||
      this.patch.start !== sampler.start ||
      this.patch.end !== sampler.end ||
      this.patch.reverse !== sampler.reverse ||
      this.patch.trigger !== sampler.trigger;
    const remap =
      sampler.mode === 'zones' &&
      (changed ||
        !this.keys ||
        sampler.layers !== this.patch.layers ||
        sampler.slices.length !== this.patch.slices.length ||
        sampler.slices.some((_, i) => rootKey(sampler, i) !== rootKey(this.patch, i)));
    if (remap) {
      this.keys = keyTable(sampler);
      this.liveTurns = sampler.layers === 'cycle' ? new Uint32Array(128) : undefined;
    } else if (sampler.mode !== 'zones') {
      this.keys = this.liveTurns = undefined;
    }
    this.patch = { ...sampler };
    this.source = sample;
    this.lanes.length = 0;
    for (const { id, key } of samplerParameters)
      if (curves[id]?.length) this.lanes.push({ key, points: curves[id], cursor: new LaneCursor(curves[id]) });
    this.controls.configure(sampler, curves, sample);
    this.ticking = this.controls.tick || !!this.lanes.length;
    this.motion.configure(this.patch, this.lanes);
    if (!changed && this.ticking && Number.isFinite(this.until)) this.automate(this.until);
    if (positions || remap)
      this.maps = this.keys
        ? sampler.slices.map((_, i) => noteRange(sampler, 0, i))
        : Array.from({ length: 128 }, (_, pitch) => noteRange(sampler, pitch));
    if (changed) this.seek();
    else
      for (let i = 0; i < this.voices.length; i++) {
        const v = this.voices[i];
        if (!v.active) continue;
        const map = this.maps[this.keys ? v.cut : v.pitch];
        if (i >= this.patch.voices || !map) this.steal(v);
        else {
          v.map(this.controls.patchAt(this.patch, v.onset), this.controls.zoneAt(map, v.onset));
          v.group = this.controls.groupAt(map, v.onset);
        }
      }
    const reschedule = this.notes !== notes && this.schedule(notes);
    // Recompute the take sequence only if the layout or root order
    // changed. Live keys have an independent counter.
    if (this.keys && (remap || reschedule)) {
      const turns = this.liveTurns ? new Uint32Array(128) : undefined;
      for (const e of this.events) e.layer = keyLayer(this.keys[e.note.pitch], e.note.velocity, turns);
    }
  }
  private schedule(notes: MidiNote[]) {
    const events = this.events,
      previous = this.notes;
    this.notes = notes;
    const rate = this.rate;
    // Velocity, pitch and duration drags normally touch just one onset.
    // Preserve the worklet's private schedule and the immutable notes
    // on both sides of the patch, including events tied at one frame.
    if (previous && this.ordered && previous.length === notes.length) {
      const { start, tail } = changedSpan(previous, notes);
      const end = notes.length - tail;
      let last = start ? events[start - 1].at : -1;
      let ordered = true;
      for (let i = start; i < end; i++) {
        const at = frames(notes[i].start, rate);
        if (at < last) {
          ordered = false;
          break;
        }
        last = at;
      }
      if (ordered && (end === events.length || events[end].at >= last)) {
        let remap = false;
        let latest = start ? events[start - 1].latestEnd : 0;
        for (let i = start; i < end; i++) {
          const e = events[i],
            note = notes[i];
          if (this.keys) {
            const group = this.keys[note.pitch];
            if (this.liveTurns) remap ||= this.keys[e.note.pitch] !== group;
            else e.layer = keyLayer(group, note.velocity);
          }
          e.at = frames(note.start, rate);
          e.hold = Math.max(1, frames(note.start + note.duration, rate) - e.at);
          e.latestEnd = latest = Math.max(latest, e.at + e.hold);
          e.note = note;
        }
        for (let i = end; i < events.length; i++) {
          const e = events[i];
          latest = Math.max(latest, e.at + e.hold);
          if (e.latestEnd === latest) break;
          e.latestEnd = latest;
        }
        if (start < this.next || events[this.next]?.at < this.until) this.until = NaN;
        return remap;
      }
    }
    let last = -1;
    this.ordered = true;
    this.events = notes.map((note) => {
      const at = frames(note.start, rate);
      if (at < last) this.ordered = false;
      last = at;
      return { note, at, hold: Math.max(1, frames(note.start + note.duration, rate) - at), latestEnd: 0 };
    });
    if (!this.ordered) this.events.sort((a, b) => a.at - b.at);
    let latest = 0;
    for (const e of this.events) e.latestEnd = latest = Math.max(latest, e.at + e.hold);
    // Inserting a future note must not cut off the current release.
    for (let i = 0; i < this.next; i++)
      if (this.events[i]?.note !== events[i]?.note) {
        this.until = NaN;
        break;
      }
    if (this.events[this.next]?.at < this.until) this.until = NaN;
    return true;
  }
  seek() {
    this.until = NaN;
    this.prior = -1;
    this.next = 0;
    this.fade = this.tailL = this.tailR = 0;
    for (const v of this.voices) v.stop();
  }
  positions(out: Int32Array, start = 0) {
    let at = start;
    for (let i = 0; i < this.patch.voices; i++) {
      const v = this.voices[i];
      if (v.active) out[at++] = v.position();
    }
    if (at < start + 32) out[at] = -1;
  }
  play(event: MidiGesture, frame = Number.isFinite(this.until) ? this.until : 0) {
    if (!this.source?.planes) return;
    if (event.type === 'on' && event.velocity > 0) {
      if (this.ticking) this.automate(frame);
      this.trigger(event.id, event.pitch, event.velocity, Infinity, 0, frame / this.rate, undefined, event);
      return;
    }
    for (const v of this.voices) {
      if (!v.active || !v.live) continue;
      if (event.type === 'panic') this.steal(v);
      else if (event.type === 'control') {
        if (event.channel === v.channel) v.control(event);
      } else if (v.id === event.id) v.off();
    }
  }
  private steal(v: SamplerVoice) {
    this.tailL = v.tailL + (this.tailL * this.fade) / ramp;
    this.tailR = v.tailR + (this.tailR * this.fade) / ramp;
    this.fade = ramp;
    v.stop();
  }
  private trigger(
    id: string,
    pitch: number,
    velocity: number,
    hold: number,
    age: number,
    start: number,
    note?: MidiNote,
    live?: MidiGesture,
    layer?: number,
    glideFrom = -1,
  ) {
    const index = this.keys
      ? (layer ?? live?.auditionCut ?? keyLayer(this.keys[pitch], velocity, this.liveTurns))
      : pitch;
    if (!this.maps[index]) return;
    const zone = this.controls.zoneAt(this.maps[index], start);
    if (this.controls.padMotion) this.controls.touch(zone.index);
    const group = this.controls.groupAt(zone, start);
    let slot = this.voices[0];
    for (let j = 0; j < this.patch.voices; j++) {
      const v = this.voices[j];
      if (group && v.active && v.group === group) this.steal(v);
      if (!v.active) {
        slot = v;
        if (!group) break;
      } else if (slot.active && v.priority() > slot.priority()) slot = v;
    }
    const previous = slot.active ? this.prior : glideFrom;
    if (slot.active) this.steal(slot);
    slot.begin(
      this.source,
      this.controls.patchAt(this.patch, start),
      zone,
      id,
      pitch,
      velocity,
      hold,
      age,
      previous,
      start,
      note?.expression,
      live,
      this.motion,
    );
    slot.group = group;
    this.prior = pitch;
  }
  private automate(time: number) {
    // Align modulation with the project clock. Neither a loop split nor
    // an extra callback between two ticks can advance the control curve.
    time = Math.floor(time / 32) * 32;
    if (this.controls.tick) {
      const size = this.patch.voices;
      this.controls.update(this.patch, time / this.rate);
      for (let i = this.patch.voices; i < size; i++) if (this.voices[i].active) this.steal(this.voices[i]);
    }
    for (let i = 0; i < this.lanes.length; i++) {
      const { key, cursor } = this.lanes[i];
      this.patch[key] = cursor.read(time / this.rate);
    }
  }
  private position(time: number) {
    for (const v of this.voices) if (v.active && !v.live) v.stop();
    if (this.ticking) {
      this.automate(time);
      this.motion.anchor(this.patch);
    }
    let low = 0,
      high = this.events.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (this.events[mid].at < time) low = mid + 1;
      else high = mid;
    }
    this.next = low;
    if (!time || !low) return;
    const p = this.patch;
    let n = 0;
    const maxTail = (this.source.frames * this.rate * 16) / this.source.rate;
    let occupied = 0;
    for (let i = low - 1; i >= 0 && n < p.voices; i--) {
      const e = this.events[i],
        age = time - e.at;
      const gatesDone = e.latestEnd + p.release * 0.001 * this.rate <= time;
      if (this.controls.triggerLane ? gatesDone && age > maxTail : p.trigger === 'gate' ? gatesDone : age > maxTail)
        break;
      const zone = this.maps[this.keys ? e.layer : e.note.pitch];
      if (!zone) continue;
      const pad = this.controls.zoneAt(zone, e.note.start);
      const group = this.controls.groupAt(pad, e.note.start);
      if (group) {
        if (occupied & (1 << group)) continue;
        occupied |= 1 << group;
      }
      if (this.controls.triggerAt(e.note.start) === 'gate') {
        if (age >= e.hold + p.release * 0.001 * this.rate) continue;
      } else {
        const length = ((pad.end - pad.start) * this.rate) / this.source.rate;
        const root = pad.root;
        const shift = p.mode === 'slices' ? 0 : (e.note.pitch - root) * p.tracking * 0.01;
        const speed = playbackStep(pad.adjustment + shift + p.tune + p.fine * 0.01);
        // A slower bend, glide or an earlier negative LFO excursion
        // may keep a one-shot alive past its nominal duration.
        if (
          age >= length * 16 ||
          (age >= length / speed && !e.note.expression?.length && !p.vibrato && !p.glide && !this.motion.active)
        )
          continue;
      }
      this.pending[n++] = i;
    }
    while (n) {
      const i = this.pending[--n],
        e = this.events[i],
        note = e.note;
      let previous = -1;
      if (p.voices === 1 && i && (p.glide || this.motion.active)) {
        const prev = this.events[i - 1];
        if (
          this.controls.triggerAt(prev.note.start) !== 'gate' ||
          prev.at + prev.hold + p.release * 0.001 * this.rate > e.at
        )
          previous = prev.note.pitch;
      }
      this.trigger(
        note.id,
        note.pitch,
        note.velocity,
        e.hold,
        time - e.at,
        note.start,
        note,
        undefined,
        e.layer,
        previous,
      );
    }
  }
  render(left: Float64Array, right: Float64Array, time: number, n: number) {
    if (!this.source?.planes || !n) return false;
    if (this.until !== time) this.position(time);
    this.until = time + n;
    let dirty = false;
    for (let now = time; now < this.until; ) {
      if (this.ticking) this.automate(now);
      while (this.next < this.events.length && this.events[this.next].at <= now) {
        const e = this.events[this.next++],
          note = e.note;
        this.trigger(note.id, note.pitch, note.velocity, e.hold, now - e.at, note.start, note, undefined, e.layer);
      }
      let stop = Math.min(this.until, this.events[this.next]?.at ?? Infinity);
      if (this.ticking) stop = Math.min(stop, now + 32 - (now % 32));
      const at = now - time;
      if (this.fade) {
        dirty = true;
        for (let j = at; j < stop - time && this.fade; j++) {
          const gain = this.fade-- / ramp;
          left[j] += this.tailL * gain;
          right[j] += this.tailR * gain;
        }
      }
      for (let j = 0; j < this.patch.voices; j++) {
        const v = this.voices[j];
        if (!v.active) continue;
        dirty = true;
        if (this.controls.padMotion) this.controls.touch(v.cut);
        v.write(this.source, this.patch, left, right, at, stop - now);
      }
      now = stop;
    }
    return dirty;
  }
}
