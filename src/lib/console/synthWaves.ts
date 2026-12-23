import type { Waveform } from './instrument';

// The tables have a repeated final sample for linear interpolation. A
// voice selects two adjacent powers-of-two harmonic limits, both below
// Nyquist, then interpolates as the pitch crosses the octave boundary.
// This avoids both a full Fourier sum per sample and popping on bends.
const size = 2048,
  mask = size - 1,
  maxBand = 8;
const sine = new Float32Array(size + 1);
for (let n = 0; n < size; n++) sine[n] = Math.sin((2 * Math.PI * n) / size);
export function read(table: Float32Array, phase: number) {
  const x = (phase - Math.floor(phase)) * size;
  const i = Math.min(mask, x | 0);
  return table[i] + (table[i + 1] - table[i]) * (x - i);
}
export const sin = (phase: number) => read(sine, phase);
// The phase accumulators already wrap at one cycle. Avoid a floor and
// range check for each of the resonator's up to eight partials per sample.
export function sinUnit(phase: number) {
  const pos = phase * size,
    i = pos | 0;
  return sine[i] + (sine[i + 1] - sine[i]) * (pos - i);
}

const spectra = {
  piano: [1, 0.57, 0.41, -0.21, 0.19, 0.22, -0.055, 0.083, 0.09, 0.072, -0.07, 0.025, 0.043, 0.02, -0.02, 0.02, 0.008],
  string: [1, 0.61, -0.31, -0.14, 0.2, 0.09, -0.073, 0.025, 0.061, -0.046, 0, 0.041, 0.018, -0.027, 0.018, 0.015],
  bow: [
    0.83, 0.8, 0.49, 0.75, 0.41, 0.38, 0.34, -0.29, 0.32, 0.23, 0.22, 0.19, 0.12, -0.1, 0.16, 0.075, 0.047, 0.054,
    -0.05, 0.047, 0.042, 0.037,
  ],
  flute: [1, 0.22, 0.06, 0.022, 0.019, 0.016, 0.005],
  reed: [1, 0.033, 0.64, 0.044, 0.36, 0.041, 0.244, 0.024, 0.12, 0.01, 0.058, 0.02, 0.04, 0.02, 0.021],
  brass: [0.81, 1, 0.89, 0.64, 0.55, 0.41, 0.25, 0.22, 0.18, 0.1, 0.09, 0.055, 0.043, 0.026, 0.018, 0.011],
  organ: [1, 0.85, 0.48, 0.42, 0.27, 0.22, 0, 0.22],
  hollow: [1, 0, -0.59, 0, 0.48, 0, -0.28, 0, 0.39, 0, -0.22, 0, 0.15, 0, -0.09, 0, 0.08, 0, -0.03],
  vowel: [0.65, 0.35, 0.69, 1, 0.57, 0.17, 0.11, 0.18, 0.31, 0.57, 0.72, 0.4, 0.19, 0.11, 0.06, 0.03],
  choir: [1, 0.44, 0.72, 0.28, 0.14, 0.21, 0.41, 0.63, 0.32, 0.16, 0.15, 0.29, 0.39, 0.13, 0.06, 0.07, 0.04],
  wire: [
    0.85, -0.34, 0.28, 0.05, 0.49, 0.19, -0.33, 0.14, 0.09, 0.32, 0.26, -0.28, 0.15, 0.33, 0.1, -0.24, 0.09, 0.08, 0.14,
    0.12, 0.07, -0.09,
  ],
  bloom: [0.61, 0.81, 0.17, 0.33, 0.11, 0.13, 0.36, 0.55, 0.26, 0.08, 0.1, 0.21, 0.24, 0.09, 0.04, 0.04, 0.03, 0.02],
};

function harmonic(shape: Waveform, n: number) {
  switch (shape) {
    case 'sine':
      return n === 1 ? 1 : 0;
    case 'triangle':
      return n % 2 ? (n % 4 === 1 ? 1 : -1) / (n * n) : 0;
    case 'square':
      return n % 2 ? 1 / n : 0;
    case 'pulse':
      return Math.sin(n * Math.PI * 0.23) / n;
    case 'saw':
      return 1 / n;
    default:
      return spectra[shape][n - 1] ?? 0;
  }
}
type Tables = Float32Array[];
const cache = new Map<Waveform, Tables>();
export function tables(shape: Waveform): Tables {
  const ready = cache.get(shape);
  if (ready) return ready;
  const max =
    shape === 'sine'
      ? 1
      : shape === 'square' || shape === 'saw' || shape === 'pulse'
        ? 256
        : shape === 'triangle'
          ? 32
          : spectra[shape].length;
  let power = 0;
  for (let n = 1; n <= max; n++) power += harmonic(shape, n) ** 2;
  const norm = Math.SQRT1_2 / Math.sqrt(power),
    shift = shape === 'pulse' ? size / 4 : 0;
  let last = 0;
  const out: Tables = [];
  const sum = new Float64Array(size + 1);
  for (let band = 0; band <= maxBand; band++) {
    const stop = Math.min(1 << band, max);
    if (last === stop) {
      out.push(out[band - 1]);
      continue;
    }
    for (let n = last + 1; n <= stop; n++) {
      const amp = harmonic(shape, n) * norm;
      if (!amp) continue;
      for (let i = 0; i < size; i++) sum[i] += amp * sine[(i * n + shift) & mask];
    }
    sum[size] = sum[0];
    out.push(new Float32Array(sum));
    last = stop;
  }
  cache.set(shape, out);
  return out;
}

export class Oscillator {
  phase = 0;
  private lo = sine;
  private hi = sine;
  private fraction = 0;
  private band: Tables;
  private frequency = -1;
  private level = 1;
  // Frequency in cycles per frame, with an allowance for modulation
  // sidebands. Fade the fundamental gently before Nyquist.
  tune(waves: Tables, f: number) {
    if (f === this.frequency && this.band === waves) return this.level;
    this.frequency = f;
    this.band = waves;
    const available = 0.47 / Math.max(f, 1e-12);
    // The table boundaries are exact powers of two. Bound both ends
    // before converting to uint32 to cover subsonic and muted partials.
    const level = available >= 1 << maxBand ? maxBand : Math.max(0, 31 - Math.clz32(available));
    this.hi = waves[level];
    this.lo = waves[Math.max(0, level - 1)];
    this.fraction = this.lo === this.hi ? 0 : Math.min(1, available / (1 << level) - 1);
    return (this.level = Math.min(1, Math.max(0, (0.495 - f) * 40)));
  }
  sample(delta: number, offset: number) {
    // The two band limits share a lookup position. The accumulator is
    // already wrapped, so only actual phase modulation needs a second wrap.
    const phase = this.phase + offset,
      next = this.phase + delta;
    this.phase = next < 1 ? next : next - Math.floor(next);
    const x = (offset ? phase - Math.floor(phase) : phase) * size;
    const i = Math.min(mask, x | 0),
      t = x - i;
    const lo = this.lo;
    const low = lo[i] + (lo[i + 1] - lo[i]) * t;
    if (!this.fraction) return low;
    const hi = this.hi;
    const high = hi[i] + (hi[i + 1] - hi[i]) * t;
    return low + (high - low) * this.fraction;
  }
}
