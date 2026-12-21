import { defaultStreaming, type Streaming } from '../listening/stream';
import { defaultMic, defaultSystems, type HardwareReadings, type Hardware } from '../listening/hardware';
import type { Delivery } from '../listening/delivery';
import type { PlaybackReport } from '../listening/streamLevels';
import { defaultMatch, type AmbienceMatch } from './ambienceMatch';
import type { RoomEvidence } from './roomCurve';
import type { Debreath, BreathCut } from './debreath';
import type { ColorLayer } from './colorMix';
import { defaultColoration, type Coloration } from './coloration';
import { defaultDereverb, type Dereverb } from './envelope';
import { defaultDewind, type Dewind } from './dewind';
import { defaultMixing, type Mixing } from './mixing';
import { defaultDeplosive, type Deplosive } from './deplosive';
import type { Normalize, Phase } from './levelPhase';
import { noiseBands, type NoiseReading } from './noiseCurve';
import { flatMix, type StemMix } from '../stems/mix';
import type { Clipper } from './clipper';
import type { DeEss, DeClip, Fade, Image, Trace } from './dynamics';
import type { SampleSpan } from '../dsp/audition';
import type { Spectrogram } from '../audioEngine';
import type { PcmAudio } from '../dsp/pcm';
import { defaultEQ, type EQ } from './eq';
import { defaultGate, type NoiseGate } from './gate';
import { defaultTarget, type Target, type TargetReport } from './target';
import type { Repair } from './repair';
import type { Denoise, Declick, Dehum, HumTrace } from './restore';
import { straight, flat, type Point, type Pitch, type Stretch } from './warp';

export type Effect =
  | EQ
  | NoiseGate
  | Target
  | Repair
  | Denoise
  | Declick
  | Dehum
  | Pitch
  | Stretch
  | Mixing
  | Streaming
  | Hardware
  | Debreath
  | AmbienceMatch
  | Deplosive
  | Dereverb
  | Dewind
  | Coloration
  | DeEss
  | DeClip
  | StemMix
  | Clipper
  | Normalize
  | Phase
  | Fade
  | Image;
export type Tools = { [E in Effect as E['kind']]: E };
export type Panel = Exclude<keyof Tools, 'eq'>;
export const toolsFor = (rate: number): Tools => ({
  eq: defaultEQ(rate),
  stems: flatMix(),
  gate: defaultGate,
  mixing: defaultMixing,
  streaming: defaultStreaming,
  systems: defaultSystems,
  microphone: defaultMic,
  ambience: defaultMatch,
  deplosive: defaultDeplosive,
  debreath: { kind: 'debreath', sensitivity: 50, mode: 'attenuate', reduction: 12, fade: 18 },
  dereverb: defaultDereverb,
  dewind: defaultDewind,
  coloration: defaultColoration(rate),
  deess: { kind: 'deess', frequency: 6500, threshold: -30, reduction: 9, attack: 0, release: 65 },
  clipper: { kind: 'clipper', ceiling: -1, truePeak: false, soft: false, knee: 3, oversample: true },
  declip: { kind: 'declip', threshold: -0.3, strength: 100, maxMs: 4 },
  normalize: {kind:'normalize', target:-1, truePeak:false},
  phase: {kind:'phase', linked:true, auto:true, angles:[0,0]},
  fade: { kind: 'fade', direction: 'in', curve: 'smooth' },
  image: {
    kind: 'image',
    pan: 0,
    width: 100,
    advanced: false,
    bands: [],
  },
  loudness: defaultTarget,
  repair: { kind: 'repair', direction: 'both', strength: 100 },
  denoise: { kind: 'denoise', depth: 12, threshold: 3, smoothing: 65, eq: noiseBands(rate).map(() => 0) },
  declick: { kind: 'declick', sensitivity: 55, width: 2, crackle: true },
  dehum: { kind: 'dehum', hz: 50, harmonics: 5, drift: 1, depth: 30 },
  pitch: { kind: 'pitch', semitones: 0, cents: 0, automate: true, line: flat() },
  stretch: { kind: 'stretch', algorithm: 'music', preserve: true, mode: 'interval', percent: 100, pins: straight(), curve: flat() },
});
export type Rendered = {
  kind: 'rendered';
  buffer: PcmAudio;
  color?: ColorLayer;
  effect: Effect;
  angles?: number[];
  report?: TargetReport;
  delivery?: Delivery;
  playback?: PlaybackReport;
  hardware?: HardwareReadings;
  peak: number;
  overs?: number;
  trace?: Trace;
  breaths?: BreathCut[];
  hum?: HumTrace;
  roomEvidence?: RoomEvidence;
  noise?: NoiseReading[];
  spectrum?: Spectrogram;
  changed?: SampleSpan[];
  firstPage?: { from: number; part: Float32Array[] };
  listen: boolean;
  note?: string;
  map?: Point[];
  difference?: PcmAudio;
  removed?: boolean;
};
export type Monitor = { kind: 'live'; overs?: number; peak?: number } | Rendered;
