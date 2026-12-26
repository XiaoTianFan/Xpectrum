import { clamp, valueAt } from './model';
import type { InstrumentCurves } from './instrument';
import type { SamplerPatch, SampleSource } from './sampler';

export const windowNames = { start: 'Sample start', end: 'Sample end', loopIn: 'Loop in', loopOut: 'Loop out' };
export type Boundary = keyof typeof windowNames;
export const boundaries = Object.keys(windowNames) as Boundary[];
export type SampleWindow = Pick<SamplerPatch, Boundary>;
export const movesWindow = (p: SamplerPatch, curves: InstrumentCurves) =>
  p.mode === 'keys' && boundaries.some((k) => curves['sampler.' + k]?.length);

// Automation uses seconds in the source file. Convert to *source* frames,
// even in a 48 kHz session playing a 44.1 kHz sample. The loop is inside
// the playable region, half-open at the right. Preserve a fixed boundary
// if the other one crosses it. For two moving ends, the start wins.
export function windowAt(p: SamplerPatch, s: SampleSource, curves: InstrumentCurves, time: number, out: SampleWindow) {
  const a = curves['sampler.start'],
    b = curves['sampler.end'];
  const l = curves['sampler.loopIn'],
    r = curves['sampler.loopOut'];
  const x = a?.length ? Math.round(s.rate * valueAt(a, time, 0)) : p.start;
  const y = b?.length ? Math.round(s.rate * valueAt(b, time, 0)) : p.end;
  const start = clamp(x, 0, (b?.length ? s.frames : p.end) - 1);
  const end = clamp(y, start + 1, s.frames);
  const v = l?.length ? Math.round(s.rate * valueAt(l, time, 0)) : p.loopIn;
  const w = r?.length ? Math.round(s.rate * valueAt(r, time, 0)) : p.loopOut;
  const loopIn = clamp(v, start, (r?.length ? end : clamp(w, start + 1, end)) - 1);
  out.start = start;
  out.end = end;
  out.loopIn = loopIn;
  out.loopOut = clamp(w, loopIn + 1, end);
  return out;
}
