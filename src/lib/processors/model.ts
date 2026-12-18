import type { PcmAudio } from '../dsp/pcm';
import { defaultEQ, type EQ } from './eq';
import { defaultGate, type NoiseGate } from './gate';
import { defaultTarget, type Target, type TargetReport } from './target';
import type { Repair } from './repair';
import type { Denoise, Declick, Dehum } from './restore';
import { straight, flat, type Point, type Pitch, type Stretch } from './warp';

export type Effect = EQ | NoiseGate | Target | Repair | Denoise | Declick | Dehum | Pitch | Stretch;
export type Tools = { [E in Effect as E['kind']]: E };
export type Panel = Exclude<keyof Tools, 'eq'>;
export const toolsFor = (rate: number): Tools => ({
  eq: defaultEQ(rate),
  gate: defaultGate,
  loudness: defaultTarget,
  repair: { kind: 'repair', direction: 'auto', strength: 100 },
  denoise: { kind: 'denoise', depth: 12, threshold: 3, smoothing: 65 },
  declick: { kind: 'declick', sensitivity: 55, width: 2, crackle: true },
  dehum: { kind: 'dehum', hz: 50, harmonics: 5, drift: 1, depth: 30 },
  pitch: { kind: 'pitch', semitones: 0, cents: 0, automate: false, line: flat() },
  stretch: { kind: 'stretch', algorithm: 'music', preserve: true, range: -1, percent: 100, pins: straight() },
});
export type Rendered = {
  kind: 'rendered';
  buffer: PcmAudio;
  effect: Effect;
  report?: TargetReport;
  peak: number;
  listen: boolean;
  note?: string;
  map?: Point[];
  difference?: PcmAudio;
  removed?: boolean;
};
export type Monitor = { kind: 'live' } | Rendered;
