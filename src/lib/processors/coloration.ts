import { interpolation4x } from '../metering/truePeak';
import { shiftFormants } from './envelope';
import { zeroPhaseHighpass } from './stereoWidth';
import type { Progress } from './repair';

export type Saturation = { style: 'tape' | 'tube' | 'soft'; drive: number };
export type ColorBand = Saturation & { hz: number; initialHz: number };
export type Coloration = {
  kind: 'coloration';
  saturation: Saturation & { on: boolean; multi: boolean; bands: ColorBand[] };
  overdrive: { on: boolean; style: 'crunch' | 'diode' | 'fold'; drive: number; tone: number };
  exciter: { on: boolean; harmonics: 'even' | 'odd' | 'both'; frequency: number; amount: number };
  formant: { on: boolean; shift: number; smoothing: number };
  mix: number;
  output: number;
};

export function colorBands(rate: number, source: Saturation): ColorBand[] {
  return [0, 160, Math.min(2800, Math.round(rate * 0.25))].map((hz) => ({
    hz,
    initialHz: hz,
    drive: source.drive,
    style: source.style,
  }));
}

export const defaultColoration = (rate: number): Coloration => ({
  kind: 'coloration',
  saturation: { on: true, multi: false, drive: 6, style: 'tape', bands: [] },
  overdrive: { on: false, drive: 12, tone: Math.min(6500, Math.floor(rate * 0.4)), style: 'crunch' },
  exciter: { on: false, harmonics: 'both', frequency: Math.min(2600, Math.floor(rate * 0.25)), amount: 30 },
  formant: { on: false, shift: 2, smoothing: 130 },
  mix: 65,
  output: 0,
});

type Shape = Saturation['style'] | Coloration['overdrive']['style'];
type Transfer = (x: number) => number;

// Produce just the nonlinear residual. Ease in from exact bypass at
// zero drive, with partial make-up attenuation for level comparisons.
function shaper(style: Shape, drive: number): Transfer {
  const gain = 10 ** (drive / 20);
  const amount = 1 - 1 / gain;
  const trim = 1 / Math.sqrt(gain);
  const curve = (v: number) => {
    switch (style) {
      case 'tape':
        return v / Math.sqrt(1 + v * v);
      case 'tube':
        return Math.tanh(v + 0.4) - Math.tanh(0.4);
      case 'soft':
        return Math.tanh(v);
      case 'crunch':
        return Math.max(-1, Math.min(1, v));
      case 'diode':
        return v < 0 ? 0.55 * Math.tanh(v / 0.55) : Math.tanh(v);
      case 'fold':
        return Math.sin(v);
    }
  };
  return (x) => amount * (trim * curve(gain * x) - x);
}

// 2x oversampling with the same symmetric Blackman-sinc half-sample
// interpolator as the true peak meter. Apply its transpose to decimate
// only the new content. This centers the result with no dry-path latency.
const kernel = interpolation4x.middle;
const half = kernel.length / 2;
function residual(x: Float32Array, between: Float32Array, transfer: Transfer) {
  const n = x.length;
  for (let i = 1 - half; i < n + half; i++) {
    let v = 0;
    if (i >= half && i <= n - half) {
      for (let k = 0; k < half; k++) v += (x[i - 1 - k] + x[i + k]) * kernel[half + k];
    } else {
      for (let k = 0; k < half; k++) {
        const a = Math.max(0, Math.min(n - 1, i - 1 - k)),
          b = Math.max(0, Math.min(n - 1, i + k));
        v += (x[a] + x[b]) * kernel[half + k];
      }
    }
    between[i + half - 1] = transfer(v);
  }
  for (let i = 0; i < n; i++) {
    let v = 0;
    for (let k = 0; k < half; k++) v += (between[i + half - 1 - k] + between[i + half + k]) * kernel[half + k];
    x[i] = 0.5 * (transfer(x[i]) + v);
  }
}

function driveBands(opt: Coloration['saturation']): ColorBand[] {
  if (!opt.on) return [];
  return opt.multi ? opt.bands : [{ ...opt, hz: 0, initialHz: 0 }];
}

export function neutralColoration(opt: Coloration) {
  return (
    !opt.output &&
    (!opt.mix ||
      (!driveBands(opt.saturation).some((band) => band.drive) &&
        !(opt.overdrive.on && opt.overdrive.drive) &&
        !(opt.exciter.on && opt.exciter.amount) &&
        !(opt.formant.on && opt.formant.shift)))
  );
}

function nonlinear(planes: Float32Array[], rate: number, opt: Coloration, progress: Progress) {
  const { overdrive, exciter } = opt;
  const bands = driveBands(opt.saturation);
  const saturation = bands.some((b) => b.drive);
  const over = overdrive.on && overdrive.drive;
  const excite = exciter.on && exciter.amount;
  if (!saturation && !over && !excite) return;
  const transfers = bands.map((b) => shaper(b.style, b.drive));
  const distort = shaper(overdrive.style, overdrive.drive);
  const even = exciter.harmonics === 'odd' ? 0 : 1;
  const odd = exciter.harmonics === 'even' ? 0 : 1;
  const addHarmonics = (x: number) => {
    const v = x * 5;
    return (exciter.amount / 500) * ((v * v) / (1 + v * v)) * (even + odd * v);
  };
  // Each block is read from untouched source with generous overlap for
  // the lowest crossover. Memory does not grow with the number of bands.
  const n = planes[0].length;
  const block = 131072;
  const lowest = Math.min(500, bands[1]?.hz ?? Infinity, excite ? exciter.frequency : Infinity);
  const pad = Math.min(n, Math.ceil((9 * rate) / lowest));
  const size = Math.min(n, block + 2 * pad);
  const work = new Float32Array(size),
    band = new Float32Array(size),
    previous = new Float32Array(size);
  const next = new Float32Array(size),
    between = new Float32Array(size + kernel.length);
  const dc = Math.exp((-2 * Math.PI * 8) / rate);
  for (let c = 0; c < planes.length; c++) {
    const x = planes[c];
    const original = new Float32Array(size);
    let bias = 0,
      previousLeft = 0;
    for (let start = 0; start < n; start += block) {
      const end = Math.min(n, start + block),
        left = Math.min(pad, start);
      const count = left + Math.min(n - start, block + pad);
      if (start) original.copyWithin(0, previousLeft + block - left, previousLeft + block);
      previousLeft = left;
      original.set(x.subarray(start, start + count - left), left);
      const wet = work.subarray(0, count),
        part = band.subarray(0, count);
      wet.set(original.subarray(0, count));
      if (saturation) {
        // Complementary zero-phase bands telescope back to the dry input.
        // Only add each band's distortion, never a filtered copy of dry.
        let upper = next.subarray(0, count),
          remainder = previous.subarray(0, count);
        remainder.set(wet);
        for (let j = 0; j < bands.length; j++) {
          if (bands[j + 1]) {
            upper.set(original.subarray(0, count));
            zeroPhaseHighpass(upper, rate, bands[j + 1].hz);
          } else upper.fill(0);
          if (bands[j].drive) {
            for (let i = 0; i < count; i++) part[i] = remainder[i] - upper[i];
            residual(part, between, transfers[j]);
            for (let i = 0; i < count; i++) wet[i] += part[i];
          }
          [upper, remainder] = [remainder, upper];
        }
      }
      if (over) {
        part.set(wet);
        residual(part, between, distort);
        const high = next.subarray(0, count);
        high.set(part);
        zeroPhaseHighpass(high, rate, overdrive.tone);
        for (let i = 0; i < count; i++) wet[i] += part[i] - high[i];
      }
      if (excite) {
        part.set(wet);
        zeroPhaseHighpass(part, rate, exciter.frequency);
        residual(part, between, addHarmonics);
        zeroPhaseHighpass(part, rate, exciter.frequency);
        for (let i = 0; i < count; i++) wet[i] += part[i];
      }
      for (let i = start; i < end; i++) {
        const sample = wet[left + i - start];
        // Block only DC generated by asymmetric curves, across block edges.
        bias += (1 - dc) * (sample - x[i] - bias);
        x[i] = sample - bias;
      }
      progress((c + end / n) / planes.length);
    }
  }
}

export function colorize(input: Float32Array[], rate: number, opt: Coloration, progress: Progress) {
  if (neutralColoration(opt)) return input;
  const mix = opt.mix / 100;
  const trim = 10 ** (opt.output / 20);
  let planes = mix && mix < 1 ? input.map((x) => x.slice()) : input;
  if (mix) {
    const formant = opt.formant.on && opt.formant.shift;
    nonlinear(planes, rate, opt, (n) => progress(n * (formant ? 0.5 : 1)));
    if (formant) planes = shiftFormants(planes, rate, formant, opt.formant.smoothing, (n) => progress(0.5 + 0.5 * n));
  }
  for (let c = 0; c < planes.length; c++) {
    const x = planes[c],
      dry = input[c];
    for (let i = 0; i < x.length; i++) x[i] = trim * (dry[i] + mix * (x[i] - dry[i]));
  }
  progress(1);
  return planes;
}
