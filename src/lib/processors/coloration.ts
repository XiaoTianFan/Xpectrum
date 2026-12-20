import { CrossoverBlocks } from './prediction';
import type { Kernel } from '../dsp/kernel';
import { portableOversampler, residual, type Oversampler, type Curve } from './oversample';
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
type Transfer = { run: (x: number) => number; curve: Curve };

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
  return { run: (x) => amount * (trim * curve(gain * x) - x), curve: { style, gain, trim, mix: amount } };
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

function nonlinear(planes: Float32Array[], rate: number, opt: Coloration, progress: Progress, engine?: Oversampler) {
  const { overdrive, exciter } = opt;
  const bands = driveBands(opt.saturation);
  const saturation = bands.some((b) => b.drive);
  const over = overdrive.on && overdrive.drive;
  const excite = exciter.on && exciter.amount;
  if (!saturation && !over && !excite) return;
  engine ??= portableOversampler();
  const transfers = bands.map((b) => shaper(b.style, b.drive));
  // A +6 dB drive step roughly doubles the slope at a zero crossing.
  // Keep the same oversampling ratio throughout the take and between
  // channels. Sharp corners need more bandwidth even at moderate drive.
  const extra = Math.min(
    4,
    overdrive.style === 'fold'
      ? Math.max(0, Math.ceil((overdrive.drive - 12) / 6))
      : Math.max(2, Math.ceil(overdrive.drive / 8)),
  );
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
  const lowest = Math.min(
    500,
    ...bands.slice(1).map((b) => Math.min(b.hz, rate / 2 - b.hz)),
    excite ? exciter.frequency : Infinity,
    over ? overdrive.tone : Infinity,
  );
  const windows = new CrossoverBlocks(rate, n, lowest);
  const { size, block, pad } = windows;
  const work = new Float32Array(size),
    band = new Float32Array(size),
    previous = new Float32Array(size);
  const next = new Float32Array(size);
  const dc = Math.exp((-2 * Math.PI * 8) / rate);
  for (let c = 0; c < planes.length; c++) {
    const x = planes[c];
    let bias = 0;
    for (let start = 0; start < n; start += block) {
      const end = Math.min(n, start + block);
      const original = windows.read(x, start);
      const count = original.length;
      const wet = work.subarray(0, count),
        part = band.subarray(0, count);
      wet.set(original);
      if (saturation) {
        // Complementary zero-phase bands telescope back to the dry input.
        // Only add each band's distortion, never a filtered copy of dry.
        let upper = next.subarray(0, count),
          remainder = previous.subarray(0, count);
        remainder.set(wet);
        for (let j = 0; j < bands.length; j++) {
          if (bands[j + 1]) {
            upper.set(original);
            zeroPhaseHighpass(upper, rate, bands[j + 1].hz);
          } else upper.fill(0);
          if (bands[j].drive) {
            for (let i = 0; i < count; i++) part[i] = remainder[i] - upper[i];
            residual(part, engine, transfers[j].run, {
              curve: transfers[j].curve,
              depth: Math.min(4, Math.max(0, Math.ceil((bands[j].drive - 6) / 6))),
            });
            for (let i = 0; i < count; i++) wet[i] += part[i];
          }
          [upper, remainder] = [remainder, upper];
        }
      }
      if (over) {
        part.set(wet);
        residual(part, engine, distort.run, {
          depth: extra,
          curve: distort.curve,
        });
        const high = next.subarray(0, count);
        high.set(part);
        zeroPhaseHighpass(high, rate, overdrive.tone);
        for (let i = 0; i < count; i++) wet[i] += part[i] - high[i];
      }
      if (excite) {
        part.set(wet);
        zeroPhaseHighpass(part, rate, exciter.frequency);
        residual(part, engine, addHarmonics, {
          depth: 2,
          curve: { style: exciter.harmonics, gain: 5, mix: exciter.amount / 500, trim: 1 },
        });
        zeroPhaseHighpass(part, rate, exciter.frequency);
        for (let i = 0; i < count; i++) wet[i] += part[i];
      }
      for (let i = start; i < end; i++) {
        const sample = wet[pad + i - start];
        // Block only DC generated by asymmetric curves, across block edges.
        bias += (1 - dc) * (sample - x[i] - bias);
        x[i] = sample - bias;
      }
      progress((c + end / n) / planes.length);
    }
  }
}

export const wetBudget = 32 * 1024 * 1024;

// The worker and the interactive preview must round exactly once, in
// the same order. The output can alias either input.
export function blendColor(dry: Float32Array, wet: Float32Array, out: Float32Array, mix: number, trim: number) {
  if (!mix) {
    for (let i = 0; i < out.length; i++) out[i] = dry[i] * trim;
    return;
  }
  if (mix === 1) {
    if (trim === 1) {
      if (wet !== out) out.set(wet);
    } else for (let i = 0; i < out.length; i++) out[i] = trim * wet[i];
    return;
  }
  for (let i = 0; i < out.length; i++) out[i] = trim * (dry[i] + mix * (wet[i] - dry[i]));
}

export function colorize(
  input: Float32Array[],
  rate: number,
  opt: Coloration,
  progress: Progress,
  engine?: Oversampler,
  kernel?: Kernel,
  keepWet?: (wet: Float32Array[]) => void,
) {
  if (neutralColoration(opt)) return input;
  const mix = opt.mix / 100;
  const trim = 10 ** (opt.output / 20);
  // Partial blends need both arrays anyway. At 100% retain an extra
  // untrimmed copy only when it fits the interactive layer budget.
  const save = keepWet && mix && (mix < 1 || trim === 1 || input[0].byteLength * input.length <= wetBudget);
  let planes = mix && (mix < 1 || (save && trim !== 1)) ? input.map((x) => x.slice()) : input;
  if (mix) {
    const formant = opt.formant.on && opt.formant.shift;
    nonlinear(planes, rate, opt, (n) => progress(n * (formant ? 0.5 : 1)), engine);
    if (formant)
      planes = shiftFormants(
        planes,
        rate,
        formant,
        opt.formant.smoothing,
        (n) => progress(0.5 + 0.5 * n),
        kernel,
        true,
      );
  }
  if (save) keepWet(planes);
  const result = save ? input : planes;
  for (let c = 0; c < planes.length; c++) blendColor(input[c], planes[c], result[c], mix, trim);
  progress(1);
  return result;
}
