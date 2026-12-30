// The same parameters are used by the channel strip, automation editor,
// archive validator and AudioWorklet. Original flat fields keep old mixes
// intact. New controls fall back to their transparent / original settings.
import { shapes as shapeNames, type Band, type EQ, type Shape } from '../processors/eq';
import type { Insert, Strip } from './model';

export const insertIds = ['eq', 'compressor', 'echo', 'reverb', 'resonator'] as const;
export type InsertId = (typeof insertIds)[number];
export const insertNames = {
  eq: 'Equalizer',
  compressor: 'Compressor',
  echo: 'Delay',
  reverb: 'Reverb',
  resonator: 'Resonator',
};
export const toneKeys = ['bass', 'body', 'mid', 'presence', 'treble'] as const;
export type ToneKey = (typeof toneKeys)[number];
export type ShapeKey = `${ToneKey}Shape`;
export const bandKeys = ['highpass', ...toneKeys, 'lowpass'] as const;
export type BandKey = (typeof bandKeys)[number];
export const toneShapes = ['bell', 'lowShelf', 'highShelf', 'highpass', 'lowpass', 'notch'] as const;
const bandTypes: Record<ToneKey, Shape> = {
  bass: 'lowShelf',
  body: 'bell',
  mid: 'bell',
  presence: 'bell',
  treble: 'highShelf',
};

const toggle = (label: string) => ({ label, min: 0, max: 1, step: 1, unit: '', toggle: true, initial: 1 });
const db = (label: string) => ({ label, min: -18, max: 18, step: 0.1, unit: 'dB', initial: 0 });
const hz = (label: string, initial: number) => ({
  label,
  min: initial ? 20 : 0,
  max: 20000,
  step: 1,
  unit: 'Hz',
  log: !!initial,
  initial,
});
const q = (label: string, initial = Math.SQRT1_2) => ({
  label,
  min: 0.1,
  max: 18,
  step: 0.01,
  unit: '',
  log: true,
  initial,
});
const percent = (label: string, initial = 0, max = 100) => ({ label, min: 0, max, step: 1, unit: '%', initial });
const eq = {
  eqOn: toggle('Enabled'),
  eqAmount: percent('Amount', 100),
  highpass: hz('Low cut', 0),
  highpassQ: q('Low cut Q'),
  bassOn: toggle('Bass enabled'),
  bassHz: hz('Bass frequency', 130),
  bass: db('Bass gain'),
  bassQ: q('Bass Q'),
  bodyOn: toggle('Low mid enabled'),
  bodyHz: hz('Low mid frequency', 380),
  body: db('Low mid gain'),
  bodyQ: q('Low mid Q', 1),
  midOn: toggle('Mid enabled'),
  midHz: hz('Mid frequency', 1200),
  mid: db('Mid gain'),
  midQ: q('Mid Q', 1),
  presenceOn: toggle('High mid enabled'),
  presenceHz: hz('High mid frequency', 3500),
  presence: db('High mid gain'),
  presenceQ: q('High mid Q', 1),
  trebleOn: toggle('Treble enabled'),
  trebleHz: hz('Treble frequency', 6500),
  treble: db('Treble gain'),
  trebleQ: q('Treble Q'),
  lowpass: hz('High cut', 0),
  lowpassQ: q('High cut Q'),
};
const compressor = {
  compressorOn: toggle('Enabled'),
  threshold: { label: 'Threshold', min: -60, max: 0, step: 0.1, unit: 'dB', initial: -18 },
  ratio: { label: 'Ratio', min: 1, max: 20, step: 0.1, unit: ':1', initial: 1 },
  attack: { label: 'Attack', min: 0.1, max: 250, step: 0.1, unit: 'ms', log: true, initial: 10 },
  release: { label: 'Release', min: 5, max: 2000, step: 1, unit: 'ms', log: true, initial: 120 },
  knee: { label: 'Knee', min: 0, max: 24, step: 0.1, unit: 'dB', initial: 0 },
  makeup: { label: 'Makeup', min: -12, max: 18, step: 0.1, unit: 'dB', initial: 0 },
  blend: percent('Mix', 100),
};
const echo = {
  echoOn: toggle('Enabled'),
  echo: percent('Delay mix'),
  delayMs: { label: 'Delay time', min: 1, max: 1500, step: 1, unit: 'ms', initial: 250 },
  feedback: percent('Feedback', 25, 90),
  pingPong: percent('Ping-pong'),
  echoTone: hz('High cut', 0),
};
const reverb = {
  reverbOn: toggle('Enabled'),
  room: percent('Reverb mix'),
  decay: { label: 'Decay', min: 0.1, max: 8, step: 0.1, unit: 's', initial: 1.5 },
  predelay: { label: 'Pre-delay', min: 0, max: 250, step: 1, unit: 'ms', initial: 0 },
  damping: hz('Damping', 5500),
  roomWidth: percent('Width', 100, 200),
};

const resonator = {
  resonatorOn: toggle('Enabled'),
  resonance: percent('Resonator mix'),
  tuneHz: { label: 'Pitch', min: 36, max: 2400, step: 0.1, unit: 'Hz', log: true, initial: 220 },
  dispersion: percent('Glass', 100),
  ringTime: { label: 'Ring', min: 0.05, max: 8, step: 0.01, unit: 's', log: true, initial: 1.8 },
  absorption: percent('Damping', 35),
  splitCents: { label: 'Stereo split', min: 0, max: 30, step: 0.1, unit: 'ct', initial: 4 },
  excitation: db('Excite'),
};

type Range = {
  label: string;
  min: number;
  max: number;
  step: number;
  unit: string;
  toggle?: boolean;
  choices?: readonly string[];
  log?: boolean;
  initial: number;
};
export const insertGroups = { eq, compressor, echo, reverb, resonator };
export const controls = { enabled: toggle('All inserts'), ...eq, ...compressor, ...echo, ...reverb, ...resonator };
export type FxKey = keyof typeof controls;
export type RackOptions = { order?: InsertId[] } & { [P in ShapeKey]?: Shape } & {
  [P in FxKey]?: P extends 'enabled' | `${string}On` ? boolean : number;
};
export type ResolvedInsert = Insert & Required<RackOptions>;
export const fxRange = (key: FxKey): Range => controls[key];
const choices = toneShapes.map((k) => shapeNames[k]);
const shapeRanges: Record<string, Range> = Object.fromEntries(
  toneKeys.map((k) => [
    k + 'Shape',
    {
      label: eq[`${k}Hz` as const].label.replace('frequency', 'shape'),
      initial: toneShapes.indexOf(bandTypes[k]),
      choices,
      min: 0,
      max: choices.length - 1,
      step: 1,
      unit: '',
    },
  ]),
);
export function insertRange(key: string): Range | undefined {
  if (!key.startsWith('fx.')) return;
  const name = key.slice(3);
  if (Object.hasOwn(controls, name)) return fxRange(name as FxKey);
  if (Object.hasOwn(shapeRanges, name)) return shapeRanges[name];
}
export const isInsertParameter = (key: string) => !!insertRange(key);
export const insertParameters = (fx: Insert) => {
  const result: {
    key: string;
    value: number;
    group: string;
    label: string;
    min: number;
    max: number;
    step: number;
    unit: string;
    log?: boolean;
    toggle?: boolean;
    choices?: readonly string[];
  }[] = [];
  function add(key: FxKey, group: string) {
    const { initial, ...range } = fxRange(key);
    result.push({ key: 'fx.' + key, group, value: Number(fx[key] ?? initial), ...range });
  }
  add('enabled', 'Inserts');
  for (const id of insertIds)
    for (const key of Object.keys(insertGroups[id])) {
      add(key as FxKey, insertNames[id]);
      if (id === 'eq' && key.endsWith('Hz')) {
        const shape = (key.slice(0, -2) + 'Shape') as ShapeKey;
        const { initial, ...range } = shapeRanges[shape];
        result.push({
          key: 'fx.' + shape,
          group: insertNames[id],
          value: fx[shape] ? toneShapes.indexOf(fx[shape]) : initial,
          ...range,
        });
      }
    }
  return result;
};
const defaults = Object.fromEntries(
  Object.entries(controls).map(([key, options]) => [key, 'toggle' in options ? true : options.initial]),
);
const shapes = Object.fromEntries(toneKeys.map((key) => [key + 'Shape', bandTypes[key]]));
// Older sessions can store a four-slot custom order. Preserve it exactly
// and offer the new, initially dry slot at the end without mutating the file.
export function insertOrder(fx: Insert): readonly InsertId[] {
  if (!fx.order) return insertIds;
  if (fx.order.length === insertIds.length) return fx.order;
  return [...fx.order, ...insertIds.filter((id) => !fx.order.includes(id))];
}
export function resolveInsert(fx: Insert): ResolvedInsert {
  return { ...defaults, ...shapes, ...fx, order: insertOrder(fx) } as ResolvedInsert;
}
export function insertOn(fx: Insert, id: InsertId) {
  return fx[`${id}On` as const] !== false;
}
export function applied(fx: Insert, id: InsertId) {
  if (!fx.enabled || !insertOn(fx, id)) return false;
  if (id === 'resonator') return !!fx.resonance;
  if (id === 'echo') return !!fx.echo;
  if (id === 'reverb') return !!fx.room;
  if (id === 'compressor') return fx.blend !== 0 && (fx.ratio > 1 || !!fx.makeup);
  if (fx.eqAmount === 0) return false;
  if (fx.highpass || fx.lowpass) return true;
  for (let i = 0; i < toneKeys.length; i++) {
    const k = toneKeys[i],
      type = fx[`${k}Shape` as const];
    if (fx[`${k}On` as const] !== false && (fx[k] || type === 'notch' || type === 'highpass' || type === 'lowpass'))
      return true;
  }
  return false;
}
export function bandFor(f: ResolvedInsert, name: BandKey): Band {
  const q = f[`${name}Q` as const];
  if (name === 'highpass' || name === 'lowpass')
    return {
      enabled: !!f[name],
      type: name,
      q,
      gain: 0,
      hz: f[name] || (name === 'highpass' ? 36 : 16500),
    };
  return {
    enabled: f[`${name}On` as const],
    type: f[`${name}Shape` as const],
    q,
    gain: f[name],
    hz: f[`${name}Hz` as const],
  };
}
export function eqFor(f: ResolvedInsert): EQ {
  return { kind: 'eq', phase: 'low', amount: f.eqAmount, bands: bandKeys.map((key) => bandFor(f, key)) };
}
export function insertTail(strip: Strip) {
  const { fx, curves } = strip;
  // A time-varying feedback setting can ring across multiple segments.
  // Use the upper bound of each control, cached for immutable curves.
  if (!fx.enabled && !curves['fx.enabled']?.length) return 0;
  const delay = (fx.echo || curves['fx.echo']?.length) && (fx.echoOn !== false || curves['fx.echoOn']?.length);
  const room = (fx.room || curves['fx.room']?.length) && (fx.reverbOn !== false || curves['fx.reverbOn']?.length);
  const resonator =
    (fx.resonance || curves['fx.resonance']?.length) && (fx.resonatorOn !== false || curves['fx.resonatorOn']?.length);
  if (!delay && !room && !resonator) return 0;
  const max = (key: FxKey) => {
    const lane = curves['fx.' + key];
    if (!lane?.length) return Number(fx[key] ?? fxRange(key).initial);
    const known = maxima.get(lane);
    if (known !== undefined) return known;
    let peak = -Infinity;
    for (const p of lane) peak = Math.max(peak, p.value);
    maxima.set(lane, peak);
    return peak;
  };
  if (!max('enabled')) return 0;
  let seconds = 0;
  if (delay && max('echoOn') && max('echo')) {
    const feedback = max('feedback');
    const taps = feedback ? Math.ceil(Math.log(1e-4) / Math.log(feedback / 100)) : 1;
    seconds += Math.min(30, (taps * max('delayMs')) / 1000);
  }
  if (room && max('reverbOn') && max('room')) seconds += max('decay') * 1.4 + max('predelay') / 1000;
  if (resonator && max('resonatorOn') && max('resonance')) seconds += max('ringTime') * 1.4;
  return seconds;
}
const maxima = new WeakMap<object, number>();

export function moveInsert(fx: Insert, id: InsertId, to: number): Insert {
  const order = [...insertOrder(fx)];
  const from = order.indexOf(id);
  if (from === to || from < 0 || to < 0 || to >= order.length) return fx;
  order.splice(from, 1);
  order.splice(to, 0, id);
  return { ...fx, order };
}
