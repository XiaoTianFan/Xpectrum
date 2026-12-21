import { available, blocks, type Advance } from './flow';
import { fft, inverseFft } from '../fft';
import type { Convolution } from '../processors/convolution';

export type Response = (hz: number) => number;
export const flatResponse: Response = () => 0;
export const ratio = (db: number) => 10 ** (db / 20);
export const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
export const logAxis = (rate: number, count = 110, low = 20) => {
  const hi = Math.min(20000, rate * 0.5);
  return Array.from({ length: count }, (_, i) => low * (hi / low) ** (i / (count - 1)));
};

// Shape-preserving cubic Hermite interpolation on a log-frequency axis.
// Zero slope at turning points stops overshoot into neighboring notches.
export function interpolate(hz: readonly number[], db: readonly number[]): Response {
  if (hz.length !== db.length || hz.length < 2) throw Error('Incomplete frequency response.');
  const x = hz.map(Math.log2),
    last = x.length - 1;
  const slope = x.slice(1).map((v, i) => (db[i + 1] - db[i]) / (v - x[i]));
  const m = x.map((v, i) => {
    if (i === 0 || i === last || slope[i - 1] * slope[i] <= 0) return 0;
    const a = x[i] - x[i - 1],
      b = x[i + 1] - x[i];
    return (3 * (a + b)) / ((a + 2 * b) / slope[i - 1] + (2 * a + b) / slope[i]);
  });
  return (f) => {
    if (f <= hz[0]) return db[0];
    if (f >= hz[last]) return db[last];
    let i = 0,
      k = last;
    while (k > i + 1) {
      const j = (i + k) >> 1;
      if (f >= hz[j]) i = j;
      else k = j;
    }
    const delta = x[k] - x[i],
      t = (Math.log2(f) - x[i]) / delta;
    return db[i] + (db[k] - db[i]) * t * t * (3 - 2 * t) + delta * t * (1 - t) * ((1 - t) * m[i] - t * m[k]);
  };
}
export const points = (...nodes: number[]): Response =>
  interpolate(
    nodes.filter((_, i) => !(i % 2)),
    nodes.filter((_, i) => !!(i % 2)),
  );

export function through(source: Response, target: Response, strength: number, recovery: number): Response {
  return (f) => {
    const a = source(f),
      b = target(f);
    // Invert broad measured boosts. Deep cuts have little recoverable
    // signal, so smoothly bound only the missing part of that correction.
    const difference = b - a;
    const boost = Math.max(0, -a);
    const knee = recovery * 0.5;
    const allowed = boost <= knee ? boost : knee + (knee ? Math.tanh((boost - knee) / knee) * knee : 0);
    return clamp(strength * Math.min(difference, Math.max(0, b) + allowed), -84, 15);
  };
}

// Real-cepstrum spectral factorization. Doubling positive quefrencies
// retains the requested log magnitude but puts the energy at the front
// of the FIR. There is no symmetric pre-echo or overall latency.
export function minimumPhase(rate: number, response: Response) {
  const taps = 2 ** Math.ceil(Math.log2(Math.max(512, rate / 6)));
  const n = 4 * taps;
  const r = new Float64Array(n),
    i = new Float64Array(n);
  for (let j = 0; j <= n / 2; j++) {
    const gain = (response((rate * j) / n) * Math.LN10) / 20;
    r[j] = gain;
    if (j) r[n - j] = gain;
  }
  inverseFft(r, i);
  for (let j = 1; j < n / 2; j++) r[j] *= 2;
  r.fill(0, n / 2 + 1);
  i.fill(0);
  fft(r, i);
  for (let j = 0; j < n; j++) {
    const gain = Math.exp(r[j]);
    r[j] = gain * Math.cos(i[j]);
    i[j] = gain * Math.sin(i[j]);
  }
  inverseFft(r, i);
  // Leave room in the last taps for an optional fractional ear delay.
  for (let j = taps / 2; j < taps; j++) r[j] *= 0.5 - 0.5 * Math.cos((2 * Math.PI * j) / taps);
  r.fill(0, taps);
  return r;
}

// Use a real and imaginary
// channel together, or pack two consecutive mono blocks into one FFT.
// Each block is transformed in place, with just a short overlap tail.
export function convolve(planes: Float32Array[], ir: Float64Array, engine: Convolution) {
  convolutionFlow(planes, ir, engine, available)(planes[0].length);
}
export function convolutionFlow(
  planes: Float32Array[],
  ir: Float64Array,
  engine: Convolution,
  input: Advance,
): Advance {
  const n = ir.length,
    overlap = n / 4,
    step = n - overlap;
  const { re, im, run } = engine(ir, 'causal');
  const [a, b] = planes;
  const tailA = new Float64Array(overlap),
    tailB = b ? new Float64Array(overlap) : tailA;
  function load(data: Float32Array, from: number, buffer: Float64Array) {
    const input = data.subarray(from, from + step);
    buffer.set(input);
    buffer.fill(0, input.length);
  }
  function store(data: Float32Array, from: number, buffer: Float64Array, tail: Float64Array) {
    const count = Math.min(data.length - from, step);
    for (let j = 0; j < Math.min(count, overlap); j++) buffer[j] += tail[j];
    data.set(buffer.subarray(0, count), from);
    tail.set(buffer.subarray(step));
  }
  const block = b ? step : 2 * step;
  return blocks(a.length, block, input, (from, end) => {
    for (let p = from; p < end; p += block) {
      const q = b ? p : p + step;
      load(a, p, re);
      load(b ?? a, q, im);
      run();
      store(a, p, re, tailA);
      if (q < a.length) store(b ?? a, q, im, tailB);
    }
  });
}
