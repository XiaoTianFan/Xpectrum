import { z } from 'zod';
import type { Tools } from '../lib/processors/model';
import { levelLimits } from '../lib/analysis/levelOverlay';

// Descriptors also build the inspector and the machine-readable API.
// Never spread unvalidated JSON into processor or editor state.
export const num = (min: number, max: number) => z.number().min(min).max(max);
export const int = (min: number, max: number) => z.int().min(min).max(max);
export const obj = z.strictObject;
export const track = int(0, Number.MAX_SAFE_INTEGER).describe('Recording ID from state');
export const label = z.string().trim().min(1).max(128);
export const depth = z.literal([16, 24, 32]);
export const percent = num(0, 100);
export const part = num(0, 1);
const flag = z.boolean();
const level = (kind: keyof typeof levelLimits) => num(levelLimits[kind].min, levelLimits[kind].max);
const opt = <T extends z.ZodRawShape>(fields: T) => obj(fields).partial();
const balance = num(-60, 18);
const intensity = num(0, 150);
const output = {
  amount: percent,
  recovery: num(0, 12),
  character: intensity,
  drive: num(-18, 18),
  match: flag,
  trim: num(-24, 12),
};
const width = num(0, 200);
const distance = num(3, 200);
const angle = num(0, 90);
const tone = z.enum(['tape', 'tube', 'soft']);
const colorDrive = num(0, 24);
const hz = num(0, 96000);
const vector = <S extends z.ZodType>(field: S) =>
  z.array(field).length(4).describe('In order, drums, bass, other, vocals');
const points = (y: z.ZodNumber) =>
  z
    .array(obj({ x: part, y }))
    .min(2)
    .max(4096);
const lufs = num(-36, -5);
export const stemModel = z.enum(['lite', 'umx', 'scnet']);
export const effectShapes = {
  eq: opt({
    phase: z.enum(['low', 'linear']),
    amount: percent,
    bands: z
      .array(
        obj({
          type: z.enum(['bell', 'lowShelf', 'highShelf', 'highpass', 'lowpass', 'notch']),
          hz: num(20, 24000),
          q: num(0.2, 16).default(1),
          gain: num(-18, 18).default(0),
          enabled: flag.default(true),
        }),
      )
      .min(1)
      .max(32),
    matchTrack: track.describe('Fit frequency response to this reference instead of supplying bands'),
  }),
  loudness: opt({ lufs, ceiling: level('loudness') }),
  normalize: opt({ target: level('normalize'), truePeak: flag }),
  clipper: opt({ ceiling: level('clipper'), truePeak: flag, soft: flag, knee: num(0.5, 12), oversample: flag }),
  gate: opt({
    threshold: level('gate'),
    attack: num(0, 500),
    release: num(0, 3000),
    hold: num(0, 1000),
    depth: num(1, 90),
    mute: flag,
    trim: flag,
    minGap: num(0, 2000),
  }),
  fade: opt({
    direction: z.enum(['in', 'out']),
    curve: z.enum(['linear', 'power', 'smooth', 'slow']),
    bend: num(-100, 100),
  }),
  mixing: opt({
    left: balance,
    right: balance,
    mid: balance,
    side: balance,
    invertLeft: flag,
    invertRight: flag,
    match: z.enum(['off', 'track', 'adaptive']),
    delay: int(-38400, 38400).describe('Signed sample delay, up to 100 ms. Positive delays right.'),
  }),
  denoise: opt({
    depth: num(1, 48),
    threshold: num(-10, 12),
    smoothing: percent,
    eq: z.array(num(-48, 48)).min(1).max(10),
    learnSelection: flag,
  }),
  dehum: opt({ hz: num(30, 200), harmonics: int(1, 16), drift: num(0, 4), depth: num(1, 60) }),
  declick: opt({ sensitivity: percent, width: num(0.1, 10), crackle: flag }),
  declip: opt({ threshold: level('declip'), strength: percent, maxMs: num(0.1, 20) }),
  deess: opt({
    frequency: num(1000, 20000),
    threshold: level('deess'),
    reduction: num(1, 30),
    attack: num(0, 50),
    release: num(5, 300),
  }),
  deplosive: opt({ sensitivity: percent, stress: percent, frequency: num(40, 500) }),
  dewind: opt({ sensitivity: percent, reduction: num(0, 30), frequency: num(80, 700), protection: percent }),
  debreath: opt({ mode: z.enum(['attenuate', 'gate']), sensitivity: percent, reduction: num(1, 48), fade: num(2, 80) }),
  dereverb: opt({
    mode: z.enum(['manual', 'auto', 'adjusted']),
    decay: num(150, 4000),
    early: num(15, 150),
    sensitivity: percent,
    smoothing: percent,
    reduction: num(0, 30),
    learnSelection: flag,
  }),
  ambience: opt({
    threshold: num(-95, 0),
    selection: flag.describe('Learn from the reference track selection'),
    mode: z.enum(['static', 'dynamic']),
    movement: percent,
    randomness: percent,
    gain: num(-48, 24),
    seed: int(1, 2147483647),
  }).extend({ source: track.describe('Learn from this other recording and mix into the active one') }),
  repair: opt({ direction: z.enum(['time', 'frequency', 'both']), strength: num(1, 100) }),
  pitch: opt({
    semitones: num(-24, 24),
    cents: num(-100, 100),
    automate: flag,
    line: points(num(-12, 12)).describe('x from 0 to 1 in time order, y in additional semitones'),
  }),
  stretch: opt({
    algorithm: z.enum(['music', 'rhythm']),
    mode: z.enum(['interval', 'curve']),
    preserve: flag,
    percent: num(25, 400),
    pins: points(part).describe('Strictly increasing normalized input x and output y, [0,0] to [1,1]'),
    curve: points(num(-1, 1)).describe('x from 0 to 1 in time order, y is log2 duration ratio'),
  }),
  coloration: opt({
    saturation: opt({
      style: tone,
      drive: colorDrive,
      on: flag,
      multi: flag,
      bands: z
        .array(obj({ hz, style: tone, drive: colorDrive }))
        .min(2)
        .max(8),
    }),
    overdrive: opt({ on: flag, style: z.enum(['crunch', 'diode', 'fold']), drive: num(0, 36), tone: num(500, 18000) }),
    exciter: opt({ on: flag, harmonics: z.enum(['even', 'odd', 'both']), frequency: num(150, 12000), amount: percent }),
    formant: opt({ on: flag, shift: num(-12, 12), smoothing: num(60, 400) }),
    mix: percent,
    output: num(-24, 12),
  }),
  image: opt({
    pan: num(-90, 90),
    width,
    advanced: flag,
    bands: z.array(obj({ hz, width })).min(2).max(8).describe('Increasing lower crossovers starting at 0 Hz'),
  }),
  phase: opt({ linked: flag, auto: flag, source: flag, angles: z.array(num(-180, 180)).min(1).max(32) }),
  stems: opt({ model: stemModel, gains: vector(balance), mute: vector(flag), solo: vector(flag) }),
  systems: opt({
    ...output,
    model: label,
    monitor: label,
    angle: z.literal([5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60]),
    binaural: flag,
    width: intensity,
    room: intensity,
    motion: intensity,
  }),
  microphone: opt({
    ...output,
    source: label,
    model: label,
    distance,
    sourceDistance: distance,
    sourceAngle: angle,
    angle,
  }),
  streaming: opt({
    platform: label,
    tier: int(0, 99).describe('Zero-based preset index'),
    codec: z.enum(['aac', 'vorbis', 'opus', 'mp3', 'flac', 'alac', 'pcm']),
    bitrate: int(24, 320),
    rate: int(0, 192000),
    depth,
    policy: z.enum(['off', 'down', 'match', 'limit']),
    target: lufs,
    ceiling: level('streaming'),
  }),
} satisfies Record<keyof Tools, z.ZodObject>;

export const effectNames = Object.keys(effectShapes) as (keyof Tools)[];
export const effectName = z.enum(effectNames);
export function variant<K extends keyof Tools>(kind: K) {
  return effectShapes[kind].extend({ kind: z.literal(kind) });
}
type Variant<K extends keyof Tools> = { kind: K } & z.output<(typeof effectShapes)[K]>;
export type Recipe = { [K in keyof Tools]: Variant<K> }[keyof Tools];
export const recipe = z.discriminatedUnion('kind', [
  variant(effectNames[0]),
  ...effectNames.slice(1).map(variant),
]) as z.ZodType<Recipe>;

export const alignmentSettings = obj({
  center: num(-86400, 86400),
  radius: num(0, 86400),
  overlap: num(10, 100),
  fit: num(20, 100),
  stretch: num(0, 50),
  spacing: num(50, 1000),
})
  .partial()
  .optional();
