import { movesWindow, windowAt, type SampleWindow } from './samplerWindow';
import type { SampleSource } from './sampler';
import type { InstrumentCurves } from './instrument';
import type { Point } from './model';
import { LaneCursor } from './lanePlayback';
import { valueAt } from './model';
import { toggleAt } from './curveEdit';
import { filters, triggers, loops, sliceLimit, type SamplerPatch, type Slice, type noteRange } from './sampler';

export const filterKeys = Object.keys(filters) as SamplerPatch['filter'][];
export const triggerKeys = Object.keys(triggers) as SamplerPatch['trigger'][];
export const loopKeys = Object.keys(loops) as SamplerPatch['loop'][];
type Zone = ReturnType<typeof noteRange>;

export const padControl = (i: number, name: string) => 'sampler.pad.' + (i + 1) + '.' + name;
type Pad = Partial<Record<'tune' | 'correction' | 'reverse' | 'group' | 'length', Point[]>> & {
  region: Slice;
  gain?: LaneCursor;
  pan?: LaneCursor;
  tick?: number;
};

// The controls which would change playback direction, end points or
// sample interpretation are read exactly once per note. Seeking across
// them must recover the original hit, not reinterpret it at the cursor.
export class SamplerLanes {
  private trigger?: Point[];
  private window?: InstrumentCurves;
  private sample?: SampleSource;
  private span = {} as SampleWindow;
  private position = NaN;
  private boundaries(time: number) {
    if (time !== this.position) {
      this.position = time;
      windowAt(this.base, this.sample, this.window, time, this.span);
    }
    return this.span;
  }
  private reverse?: Point[];
  private loop?: Point[];
  private root?: Point[];
  private filter?: Point[];
  private voices?: Point[];
  private pads?: Pad[];
  private time = NaN;
  padMotion = false;
  private base: SamplerPatch;
  private scratch = {} as Zone;
  private values: SamplerPatch;
  active = false;
  tick = false;
  get triggerLane() {
    return !!this.trigger?.length;
  }

  configure(p: SamplerPatch, curves: InstrumentCurves, source: SampleSource) {
    this.sample = source;
    this.window = movesWindow(p, curves) ? curves : undefined;
    this.position = NaN;
    this.base = p;
    this.trigger = curves['sampler.trigger'];
    this.reverse = curves['sampler.reverse'];
    this.root = p.mode === 'keys' ? curves['sampler.root'] : undefined;
    this.loop = curves['sampler.loop'];
    this.filter = curves['sampler.filter'];
    this.voices = curves['sampler.voices'];
    this.padMotion = false;
    this.time = NaN;
    this.pads = undefined;
    if (p.mode !== 'keys')
      for (const key in curves) {
        if (!key.startsWith('sampler.pad.') || !curves[key]?.length) continue;
        const parts = key.split('.');
        const i = +parts[2] - 1;
        if (!p.slices[i] || i >= sliceLimit) continue;
        const pads = (this.pads ??= []);
        const pad = (pads[i] ??= { region: { ...p.slices[i] } } as Pad);
        const field = parts[3];
        if (field === 'pan' || field === 'gain') {
          this.padMotion = true;
          pad[field] = new LaneCursor(curves[key]);
        } else if (
          field === 'group' ||
          field === 'tune' ||
          field === 'correction' ||
          field === 'reverse' ||
          field === 'length'
        )
          pad[field] = curves[key];
      }
    this.active = !!(
      this.window ||
      this.pads ||
      this.trigger?.length ||
      this.loop?.length ||
      this.root?.length ||
      this.reverse?.length
    );
    this.tick = !!(this.filter?.length || this.voices?.length || this.padMotion);
    // Shared control state for in-progress voices is separate from note-on decisions.
    this.values = this.active ? { ...p } : undefined;
  }
  update(p: SamplerPatch, time: number) {
    if (this.filter) p.filter = filterKeys[toggleAt(this.filter, time, filterKeys.indexOf(this.base.filter))];
    if (this.voices) p.voices = toggleAt(this.voices, time, this.base.voices);
    this.time = time;
  }
  // Read only pads with an audible voice. Chords and repeated triggers
  // share the same pair of values at a given control boundary.
  touch(index: number) {
    const pad = this.pads[index];
    if (!pad || pad.tick === this.time) return;
    pad.tick = this.time;
    if (pad.gain) pad.region.gain = pad.gain.read(this.time);
    if (pad.pan) pad.region.pan = pad.pan.read(this.time);
  }
  triggerAt(time: number) {
    return this.trigger?.length ? triggerKeys[toggleAt(this.trigger, time, 0)] : this.base.trigger;
  }
  // These methods return reusable scratch objects. Voices copy just the
  // latched fields into their own storage before another note starts.
  patchAt(p: SamplerPatch, time: number) {
    if (!this.active) return p;
    const v = Object.assign(this.values, p);
    if (this.window) Object.assign(v, this.boundaries(time));
    v.trigger = this.triggerAt(time);
    if (this.loop?.length) v.loop = loopKeys[toggleAt(this.loop, time, 0)];
    return v;
  }
  zoneAt(zone: Zone, time: number) {
    if (!this.active) return zone;
    const z = Object.assign(this.scratch, zone);
    if (this.window) {
      const w = this.boundaries(time);
      z.start = w.start;
      z.end = w.end;
    }
    const pad = this.pads?.[z.index];
    const r = z.region;
    const reverse = this.reverse?.length ? !!toggleAt(this.reverse, time, 0) : this.base.reverse;
    z.reverse = reverse !== (pad?.reverse ? !!toggleAt(pad.reverse, time, 0) : !!r?.reverse);
    if (this.root?.length) z.root = toggleAt(this.root, time, z.root);
    if (r) {
      if (pad) {
        z.region = pad.region;
        if (pad.correction && this.base.mode === 'zones')
          z.adjustment += (valueAt(pad.correction, time, 0) - (r.correction ?? 0)) * 0.01;
        if (pad.tune) z.adjustment += valueAt(pad.tune, time, r.tune) - r.tune;
      }
      if (this.triggerLane || pad?.length) {
        const base = this.base;
        const stop = this.triggerAt(time) === 'through' ? base.end : (base.slices[z.index + 1]?.frame ?? base.end);
        const percent = pad?.length ? valueAt(pad.length, time, r.length) : r.length;
        z.end = z.start + Math.max(1, Math.round(((stop - z.start) * percent) / 100));
      }
    }
    return z;
  }
  groupAt(zone: Zone, time: number) {
    const points = this.pads?.[zone.index]?.group;
    return points ? toggleAt(points, time, 0) : (zone.region?.group ?? 0);
  }
}
