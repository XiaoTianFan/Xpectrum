import type { SelectionArea } from '../../store';

export const modes = {
  image: {
    scan: ['Spectral scan', 'Scan left to right. Brighter pixels sound louder.'],
    edges: ['Edge traces', 'Hear the outlines. Flat areas fall silent.'],
    fft: ['Spatial FFT', 'Broad patterns make low tones. Fine texture makes high tones.'],
    wave: ['Wavetable', 'Each column becomes one cycle of a changing waveform.'],
  },
  video: {
    motion: ['Motion', 'Moving areas sound out. Still frames fall silent.'],
    exposure: ['Frame brightness', 'Read each frame from bottom to top, from bass to treble.'],
    slit: ['Slit scan', 'Listen to one vertical slice as the picture changes.'],
    hue: ['Color spectrum', 'Map saturated colors from red through green to violet.'],
  },
  text: {
    tones: ['Token pulses', 'Repeated words share a pitch. Punctuation adds rests.'],
    bits: ['Code bands', 'Each UTF-8 byte opens a distinct set of eight frequency bands.'],
    print: ['Text spectrogram', 'Write the visible letters into the spectrum.'],
  },
} as const;

export type Medium = keyof typeof modes;
export type Mapping = { [K in Medium]: keyof (typeof modes)[K] }[Medium];
export const grays = {
  luma: 'Luma',
  linear: 'Linear light',
  mean: 'Average',
  lightness: 'Lightness',
  red: 'Red',
  green: 'Green',
  blue: 'Blue',
  saturation: 'Chroma',
} as const;
export const scales = { mel: 'Mel', linear: 'Linear', log: 'Logarithmic' } as const;
export type Scale = keyof typeof scales;
export type Gray = keyof typeof grays;
export type Output = 'track' | 'layer' | 'mask';
export type Settings = {
  mapping: Mapping;
  output: Output;
  gray: Gray;
  scale: Scale;
  low: number;
  high: number;
  seconds: number;
  contrast: number;
  trace: boolean;
  bands: number;
  width: number;
  invert: boolean;
  // Mapping-specific parameters
  tile: 32 | 64 | 128;
  focus: 'all' | 'horizontal' | 'vertical';
  fundamental: number;
  threshold: number;
  slit: number;
  unit: 'word' | 'grapheme';
  decay: number;
  weight: 'regular' | 'bold';
  level: number;
  depth: number;
};

export const limits = {
  maxText: 32768,
  maxGlyphs: 160,
  maxBytes: 2 ** 20,
  maxSeconds: 300,
  maxSamples: 14400000,
  maxFrames: 2400,
  minSeconds: 0.1,
} as const;
export function defaults(kind: Medium): Settings {
  return {
    mapping: kind === 'image' ? 'scan' : kind === 'video' ? 'motion' : 'tones',
    output: 'track',
    gray: 'luma',
    scale: 'mel',
    low: kind === 'text' ? 150 : 80,
    high: kind === 'text' ? 1800 : 8000,
    seconds: 8,
    contrast: 1,
    width: 50,
    trace: false,
    bands: 3,
    invert: false,
    tile: 64,
    focus: 'all',
    fundamental: 110,
    threshold: 3,
    slit: 50,
    unit: 'word',
    decay: 55,
    weight: 'bold',
    level: -9,
    depth: 24,
  };
}
export const clamp = (n: number, low = 0, high = 1) => Math.max(low, Math.min(high, n));
export function upperLimit(rate: number) {
  return Math.min(20000, Math.floor(rate * 0.48));
}
export function validate(kind: Medium, s: Settings, rate: number) {
  if (!Object.hasOwn(modes[kind], s.mapping)) throw Error('Choose a mapping for this source.');
  if (
    !Object.hasOwn(scales, s.scale) ||
    !Object.hasOwn(grays, s.gray) ||
    !['track', 'layer', 'mask'].includes(s.output) ||
    ![32, 64, 128].includes(s.tile) ||
    !['all', 'horizontal', 'vertical'].includes(s.focus) ||
    !['word', 'grapheme'].includes(s.unit) ||
    !['regular', 'bold'].includes(s.weight) ||
    typeof s.invert !== 'boolean' ||
    typeof s.trace !== 'boolean'
  )
    throw Error('Unknown media mapping option.');
  const valid = (x: number, min: number, max: number) => Number.isFinite(x) && x >= min && x <= max;
  if (!valid(s.seconds, limits.minSeconds, limits.maxSeconds))
    throw Error('Set a duration from 0.1 to 300 seconds.');
  if (!valid(s.low, 20, upperLimit(rate)) || !valid(s.high, s.low + 20, upperLimit(rate)))
    throw Error('Set a frequency range at least 20 Hz wide, within 20–' + upperLimit(rate) + ' Hz.');
  if (
    !valid(s.contrast, 0.2, 4) ||
    !valid(s.width, 0, 100) ||
    !valid(s.threshold, 0, 50) ||
    !valid(s.slit, 0, 100) ||
    !valid(s.fundamental, 20, 1000) ||
    !valid(s.decay, 0, 100) ||
    !valid(s.level, -60, 6) ||
    !valid(s.depth, 0, 80) ||
    !Number.isInteger(s.bands) ||
    !valid(s.bands, 1, 8)
  )
    throw Error('A sound control is out of range.');
  if (s.mapping === 'wave' && s.fundamental >= s.high) throw Error('Set the fundamental below the upper limit.');
}

// Coordinates always run from bass (0) to treble (1). Only raster input
// and the two plotted axes need to flip their y coordinates.
export function pitchAt(y: number, s: Pick<Settings, 'scale' | 'low' | 'high'>) {
  const { low, high, scale } = s;
  if (scale === 'linear') return low + (high - low) * y;
  const k = scale === 'mel' ? 700 : 0;
  return (low + k) * ((high + k) / (low + k)) ** y - k;
}
export function rowAt(hz: number, s: Pick<Settings, 'scale' | 'low' | 'high'>) {
  const { low, high, scale } = s;
  if (scale === 'linear') return (hz - low) / (high - low);
  const k = scale === 'mel' ? 700 : 0;
  return Math.log((hz + k) / (low + k)) / Math.log((high + k) / (low + k));
}

export type Raster = { kind: 'image'; width: number; height: number; rgba: Uint8ClampedArray };
export type Script = { kind: 'text'; text: string; glyphs?: Raster };
export type Field = { width: number; height: number; energy: Float32Array; pan?: Float32Array };
export function field(width: number, height: number, stereo = false): Field {
  return {
    width,
    height,
    energy: new Float32Array(width * height),
    pan: stereo ? new Float32Array(width * height) : undefined,
  };
}
// Video decoders release the full frames immediately. Four compact timelines
// let the user change mappings or duration without re-decoding the video.
export type Film = {
  kind: 'video';
  seconds: number;
  motion: Field;
  exposure: Field;
  hue: Field;
  slits: Uint8Array;
  slices: number;
};
export type Material = Raster | Film | Script;
export type Edit = {
  rate: number;
  length: number;
  start: number;
  regions: SelectionArea[];
  inverted: boolean;
  hardness: number;
  dry: Float32Array[];
};
export type Request = { material: Material; settings: Settings; edit?: Edit };
export type Render = {
  rate: number;
  planes: Float32Array[];
  peak: number;
  chart: Uint8Array;
  originalChart?: Uint8Array;
  unchanged?: boolean;
  // The effective image (including inversion, edges, or FFT analysis).
  image?: { width: number; height: number; pixels: Uint8ClampedArray };
  note?: string;
};
export type Report = (part: number) => void;
export const chartWidth = 560,
  chartHeight = 160;
