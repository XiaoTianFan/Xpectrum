import type { InstrumentCurves, InstrumentState, MidiGesture, MidiNote } from './instrument';
import { valueAt, type Point } from './model';
import { noteRange, samplerParameters, type SampleSource, type SamplerPatch, type SamplerKey } from './sampler';
import { SamplerVoice, type Zone } from './samplerVoice';

type Scheduled = { at: number; hold: number; note: MidiNote };
type Lane = { key: SamplerKey; points: Point[] };
const frames = (t: number, rate: number) => Math.round(t * rate + 1e-5);
const ramp = 64;
// Live keys, scheduled MIDI, stopped-transport audition and mixdowns
// share the same bounded voice pool. Decoding and onset analysis have
// already finished by the time a sample reaches this processor.
export class Sampler {
  private patch: SamplerPatch;
  private source: SampleSource;
  private maps: Zone[] = [];
  private notes: MidiNote[];
  private events: Scheduled[] = [];
  private next = 0;
  private until = NaN;
  hasLiveNotes() {
    for (let i = 0; i < this.voices.length; i++) if (this.voices[i].active && this.voices[i].live) return true;
    return false;
  }
  private voices: SamplerVoice[];
  private lanes: Lane[] = [];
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
      this.patch.slices !== sampler.slices ||
      this.patch.start !== sampler.start ||
      this.patch.end !== sampler.end ||
      this.patch.reverse !== sampler.reverse ||
      this.patch.trigger !== sampler.trigger;
    this.patch = { ...sampler };
    this.source = sample;
    this.lanes.length = 0;
    for (const { id, key } of samplerParameters) if (curves[id]?.length) this.lanes.push({ key, points: curves[id] });
    if (positions) this.maps = Array.from({ length: 128 }, (_, pitch) => noteRange(sampler, pitch));
    if (changed) this.seek();
    else
      for (let i = 0; i < this.voices.length; i++) {
        const v = this.voices[i];
        if (!v.active) continue;
        if (i >= sampler.voices || !this.maps[v.pitch]) this.steal(v);
        else v.map(sampler, this.maps[v.pitch]);
      }
    if (this.notes !== notes) {
      this.notes = notes;
      const prior = this.events;
      this.events = notes
        .map((note) => ({
          note,
          at: frames(note.start, this.rate),
          hold: Math.max(1, frames(note.duration, this.rate)),
        }))
        .sort((a, b) => a.at - b.at);
      // Future insertions do not cut off a ringing tail or retrigger
      // notes already sounding when the playhead reaches an edit.
      for (let i = 0; i < this.next; i++)
        if (this.events[i]?.note !== prior[i].note) {
          this.until = NaN;
          break;
        }
      if (this.events[this.next]?.at < this.until) this.until = NaN;
    }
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
  play(event: MidiGesture) {
    if (!this.source?.planes) return;
    if (event.type === 'on' && event.velocity > 0) {
      this.trigger(event.id, event.pitch, event.velocity, Infinity, 0, 0, undefined, event);
      return;
    }
    for (const v of this.voices) {
      if (!v.active || !v.live) continue;
      if (event.type === 'panic') this.steal(v);
      else if (event.type === 'control') {
        if (event.channel === v.channel) v.control(event);
      } else if (v.id === event.id) v.off(this.patch);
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
  ) {
    const zone = this.maps[pitch];
    if (!zone) return;
    const group = zone.region?.group;
    let slot = this.voices[0];
    for (let j = 0; j < this.patch.voices; j++) {
      const v = this.voices[j];
      if (group && v.active && v.group === group) this.steal(v);
      if (!v.active) {
        slot = v;
        if (!group) break;
      } else if (slot.active && v.priority() > slot.priority()) slot = v;
    }
    const previous = slot.active ? this.prior : -1;
    if (slot.active) this.steal(slot);
    slot.begin(this.source, this.patch, zone, id, pitch, velocity, hold, age, previous, start, note?.expression, live);
    this.prior = pitch;
  }
  private automate(time: number) {
    // Align modulation with the project clock. Neither a loop split nor
    // an extra callback between two ticks can advance the control curve.
    time = Math.floor(time / 32) * 32;
    for (let i = 0; i < this.lanes.length; i++) {
      const { key, points } = this.lanes[i];
      this.patch[key] = valueAt(points, time / this.rate, this.patch[key]);
    }
  }
  private position(time: number) {
    for (const v of this.voices) if (v.active && !v.live) v.stop();
    if (this.lanes.length) this.automate(time);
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
      if (p.trigger !== 'gate' && age > maxTail) break;
      const pad = this.maps[e.note.pitch];
      if (!pad) continue;
      const group = pad.region?.group ?? 0;
      if (group) {
        if (occupied & (1 << group)) continue;
        occupied |= 1 << group;
      }
      if (p.trigger === 'gate') {
        if (age >= e.hold + p.release * 0.001 * this.rate) continue;
      } else {
        const length = ((pad.end - pad.start) * this.rate) / this.source.rate;
        const speed = Math.min(16, Math.max(0.0625, 2 ** ((pad.semitones + p.tune + p.fine * 0.01) / 12)));
        if (age >= length / speed) continue;
      }
      this.pending[n++] = i;
    }
    while (n) {
      const e = this.events[this.pending[--n]],
        note = e.note;
      this.trigger(note.id, note.pitch, note.velocity, e.hold, time - e.at, note.start, note);
    }
  }
  render(left: Float64Array, right: Float64Array, time: number, n: number) {
    if (!this.source?.planes || !n) return false;
    if (this.until !== time) this.position(time);
    this.until = time + n;
    let dirty = false;
    for (let now = time; now < this.until; ) {
      if (this.lanes.length) this.automate(now);
      while (this.next < this.events.length && this.events[this.next].at <= now) {
        const e = this.events[this.next++],
          note = e.note;
        this.trigger(note.id, note.pitch, note.velocity, e.hold, now - e.at, note.start, note);
      }
      let stop = Math.min(this.until, this.events[this.next]?.at ?? Infinity);
      if (this.lanes.length) stop = Math.min(stop, now + 32 - (now % 32));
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
        v.write(this.source, this.patch, left, right, at, stop - now);
      }
      now = stop;
    }
    return dirty;
  }
}
