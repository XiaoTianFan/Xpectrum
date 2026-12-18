import type { PcmAudio } from '../dsp/pcm';
import { defaultEQ, type EQ } from './eq';
import { defaultGate, type NoiseGate } from './gate';
import { defaultTarget, type Target, type TargetReport } from './target';

export type Effect = EQ | NoiseGate | Target;
export type Tools = { eq: EQ; gate: NoiseGate; loudness: Target };
export const toolsFor = (rate: number): Tools => ({
  eq: defaultEQ(rate), gate: defaultGate, loudness: defaultTarget,
});
export type Rendered = {
  kind: 'rendered'; buffer: PcmAudio; effect: Effect; report?: TargetReport; peak: number; listen: boolean;
};
export type Monitor = { kind: 'live' } | Rendered;
