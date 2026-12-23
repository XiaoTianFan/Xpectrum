import type { InstrumentState, InstrumentCurves } from './instrument';
import type { PreparedPart } from './instrumentLoop';
import { Synth } from './synth';
export type PartJob = { at: number; frames: number; rate: number; state: InstrumentState; curves: InstrumentCurves };
// Dry, double precision and complete through release. No faders,
// downstream automation or effects are ever baked into a part.
export function renderPart(job: PartJob, shared: boolean): PreparedPart {
  const { rate, state, curves, at, frames } = job;
  const engine = new Synth(rate);
  engine.configure(state, curves);
  const data = shared ? new Float64Array(new SharedArrayBuffer(frames * 16)) : new Float64Array(frames * 2);
  const block = 2048;
  const l = new Float64Array(block),
    r = new Float64Array(block);
  for (let j = 0; j < frames; j += block) {
    const n = Math.min(block, frames - j);
    l.fill(0);
    r.fill(0);
    engine.render(l, r, at + j, n);
    data.set(n === block ? l : l.subarray(0, n), j);
    data.set(n === block ? r : r.subarray(0, n), frames + j);
  }
  return { at, data };
}
