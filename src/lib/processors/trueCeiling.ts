import { interpolation4x } from '../metering/truePeak';

// True-peak meters differ in reconstruction filter, sampling grid and
// treatment of file edges. Guard the most restrictive result after the
// nonlinear stage AND the anti-alias filter, on the actual returned PCM.
const taps = 144,
  block = 16384,
  step = 16,
  pad = taps / 2 - 1;

// ITU-R BS.1770-5, Annex 2, example four-phase interpolator (Q13).
const p0 = [14, 90, -161, 272, -487, 1125, 7964, -838, 390, -218, 122, -68];
const p1 = [-239, 240, -424, 730, -1364, 3810, 6388, -1641, 832, -477, 271, -155];
function bessel(x: number) {
  let sum = 1,
    factor = 1;
  for (let i = 1; i < 24; i++) sum += factor *= (x * x) / (4 * i * i);
  return sum;
}
function sinc(size: number, phase: number, beta: number) {
  return Float32Array.from({ length: size }, (_, i) => {
    const t = Math.PI * (i - (size / 2 - 1) - phase);
    const r = (t * 2) / size;
    const window = beta
      ? bessel(beta * Math.sqrt(Math.max(0, 1 - (r / Math.PI) ** 2))) / bessel(beta)
      : 0.42 + 0.5 * Math.cos(r) + 0.08 * Math.cos(2 * r);
    return (window * Math.sin(t)) / t;
  });
}
const { quarter, middle } = interpolation4x;
// Short and long reconstruction windows differ most on clipped signals
// near Nyquist. Check several bandwidths, including a long reference path.
const phases = (size: number, beta: number) => Array.from({ length: 15 }, (_, i) => sinc(size, (i + 1) / 16, beta));
const bank = [
  ...[p0, p1, p1.slice().reverse(), p0.slice().reverse()].map((p) => Float32Array.from(p, (n) => n / 8192)),
  ...[quarter, middle, quarter.slice().reverse()].map((p) => Float32Array.from(p)),
  ...phases(20, 5),
  ...phases(20, 10),
  ...phases(32, 9),
  ...phases(64, 0),
  ...phases(taps, 9),
];

// Summation by parts bounds a filter using the two centre samples plus
// first differences on either side. This is much tighter on music than
// max(abs(x)) * sum(abs(h)). Skip only when every reconstruction would be
// below BOTH a known peak and the threshold for gain correction.
let centreWeight = 0,
  differenceWeight = 0;
for (const kernel of bank) {
  let left = 0,
    right = 0,
    gradient = 0;
  for (let i = 0; i < kernel.length / 2; i++) {
    gradient += Math.abs(left) + Math.abs(right);
    left += kernel[i];
    right += kernel[kernel.length - 1 - i];
  }
  centreWeight = Math.max(centreWeight, Math.abs(left) + Math.abs(right));
  differenceWeight = Math.max(differenceWeight, gradient);
}

type Exports = {
  memory: WebAssembly.Memory;
  skip(): number;
  input(): number;
  output(): number;
  filters(): number;
  padding(): number;
  detect(bins: number, phases: number): void;
};
export type Detector = {
  samples: Float32Array;
  skip: Uint8Array;
  measure(bins: number): Float32Array;
};

export function simdDetector(instance: WebAssembly.Instance): Detector {
  const wasm = instance.exports as unknown as Exports;
  const memory = wasm.memory.buffer;
  const samples = new Float32Array(memory, wasm.input(), block + taps);
  const maxima = new Float32Array(memory, wasm.output(), block / step);
  const skip = new Uint8Array(memory, wasm.skip(), block / step);
  const filters = new Float32Array(memory, wasm.filters(), taps * bank.length);
  const padding = new Uint8Array(memory, wasm.padding(), bank.length);
  bank.forEach((kernel, i) => {
    padding[i] = (taps - kernel.length) / 2;
    filters.set(kernel, i * taps + padding[i]);
  });
  return {
    samples,
    skip,
    measure(bins) {
      wasm.detect(bins, bank.length);
      return maxima;
    },
  };
}

export async function loadDetector() {
  try {
    const response = await fetch(new URL('../dsp/ceiling.wasm', import.meta.url));
    return simdDetector((await WebAssembly.instantiate(await response.arrayBuffer())).instance);
  } catch {
    return scalarDetector();
  }
}

// Zero-based offset points to the beginning of the widest FIR support.
function at(input: Float32Array, offset: number) {
  let peak = 0;
  for (const kernel of bank) {
    const first = offset + (taps - kernel.length) / 2;
    let v = 0;
    for (let j = 0; j < kernel.length; j++) v += input[first + j] * kernel[j];
    peak = Math.max(peak, Math.abs(v));
  }
  return peak;
}

export function scalarDetector(): Detector {
  const samples = new Float32Array(block + taps),
    maxima = new Float32Array(block / step);
  const skip = new Uint8Array(block / step);
  return {
    samples,
    skip,
    measure(bins) {
      for (let b = 0; b < bins; b++) {
        if (skip[b]) continue;
        let max = 0;
        for (let i = b * step; i < (b + 1) * step; i++) max = Math.max(max, at(samples, i));
        maxima[b] = max;
      }
      return maxima;
    },
  };
}

export function inspect(
  x: Float32Array,
  detector: Detector,
  peaks: Float32Array,
  target = 0,
  progress?: (n: number) => void,
) {
  const { samples, skip } = detector;
  const n = x.length;
  const slopes = target ? new Float32Array(peaks.length) : null;
  let sampleMax = 0,
    previous = 0;
  for (let b = 0; b < peaks.length; b++) {
    let max = 0,
      slope = 0;
    for (let i = b * step; i < Math.min(n, (b + 1) * step); i++) {
      max = Math.max(max, Math.abs(x[i]));
      slope = Math.max(slope, Math.abs(x[i] - previous));
      previous = x[i];
    }
    peaks[b] = max;
    sampleMax = Math.max(sampleMax, max);
    if (slopes) slopes[b] = b === peaks.length - 1 ? Math.max(slope, Math.abs(previous)) : slope;
  }
  if (sampleMax === 0) return 0;
  // Leave ample rounding room for 144 single-precision multiply-adds.
  const cutoff = Math.min(sampleMax, target) * 0.999;
  const halo = Math.ceil(taps / 2 / step);
  for (let start = 0; start < n; start += block) {
    progress?.(start / n);
    const end = Math.min(n, start + block);
    const count = Math.ceil((end - start) / step);
    let needed = false;
    for (let i = 0; i < count; i++) {
      const b = start / step + i;
      let slope = 0;
      if (slopes)
        for (let j = Math.max(0, b - halo); j <= Math.min(peaks.length - 1, b + halo); j++)
          slope = Math.max(slope, slopes[j]);
      const bound = centreWeight * Math.max(peaks[b], peaks[b + 1] ?? 0) + differenceWeight * slope;
      skip[i] = +(bound < cutoff);
      if (!skip[i]) needed = true;
    }
    if (!needed) continue;
    samples.fill(0, 0, count * step + taps);
    samples.set(x.subarray(Math.max(0, start - pad), end + taps / 2), Math.max(0, pad - start));
    const measured = detector.measure(count);
    for (let b = 0; b < count; b++) {
      if (!skip[b]) peaks[start / step + b] = Math.max(peaks[start / step + b], measured[b]);
    }
  }
  // A meter may start with silence or mirror the edge like libswresample.
  // Include the leading and trailing interpolation tails of the zero pad.
  // Run edge phases in the same SIMD batches as the interior. Use a
  // scalar dot product only for a partial final bin on mirrored data.
  const edge = (first: number, last: number, mirror: boolean) => {
    const start = Math.floor(first / step) * step;
    const bins = Math.ceil((last - start) / step);
    const full = mirror && last === n ? Math.floor((n - start) / step) : bins;
    for (let j = 0; j < bins * step + taps; j++) {
      const i = start - pad + j;
      const k = !mirror ? i : i < 0 ? -i : i >= n ? 2 * n - 1 - i : i;
      samples[j] = k >= 0 && k < n ? x[k] : 0;
    }
    skip.fill(0, 0, full);
    const measured = detector.measure(full);
    for (let j = 0; j < full; j++) {
      const b = Math.min(peaks.length - 1, Math.max(0, start / step + j));
      peaks[b] = Math.max(peaks[b], measured[j]);
    }
    for (let j = full * step; j < last - start; j++)
      peaks[peaks.length - 1] = Math.max(peaks[peaks.length - 1], at(samples, j));
  };
  edge(-taps / 2, 0, false);
  edge(n, n + taps / 2, false);
  edge(0, Math.min(n, halo * step), true);
  if (n > halo * step) edge(n - taps / 2, n, true);
  let top = 0;
  for (let j = 0; j < peaks.length; j++) top = Math.max(peaks[j], top);
  return top;
}

// Correct only the neighbourhood of overshoots. Five bins of flat gain
// protect the longest FIR, with short, linear ramps to/from unity. Check the
// resulting float samples again: modulating gain can expose a new peak.
export function constrain(
  x: Float32Array,
  rate: number,
  limit: number,
  detector: Detector,
  trace: Float32Array,
  stride: number,
  progress?: (n: number) => void,
) {
  const peaks = new Float32Array(Math.ceil(x.length / step));
  const target = limit * 10 ** (-0.075 / 20);
  let peak = inspect(x, detector, peaks, target, (n) => progress?.(n * 0.45));
  for (let pass = 0; peak > limit && pass < 3; pass++) {
    const gains = new Float32Array(peaks.length + 1).fill(1);
    if (pass === 2) gains.fill(target / peak);
    else {
      for (let b = 0; b < peaks.length; b++) {
        if (peaks[b] <= target) continue;
        const gain = target / peaks[b];
        for (let i = Math.max(0, b - 5); i <= Math.min(peaks.length, b + 6); i++) gains[i] = Math.min(gains[i], gain);
      }
      const slope = step / Math.max(step, rate * 0.002);
      for (let j = 1; j < gains.length; j++) gains[j] = Math.min(gains[j], gains[j - 1] + slope);
      for (let j = gains.length - 2; j >= 0; j--) gains[j] = Math.min(gains[j], gains[j + 1] + slope);
    }
    // Add each pass's change to the existing oversampled clipping trace.
    let bin = -1,
      previous = 1;
    for (let b = 0; b < peaks.length; b++) {
      const start = b * step,
        delta = (gains[b + 1] - gains[b]) / step;
      if (gains[b] === 1 && delta === 0) continue;
      for (let i = start; i < Math.min(x.length, start + step); i++) {
        const gain = gains[b] + delta * (i - start);
        if (!x[i] || gain === 1) continue;
        x[i] *= gain;
        const next = Math.floor(i / stride);
        if (next !== bin) {
          bin = next;
          previous = Math.max(1, trace[bin]);
        }
        trace[bin] = Math.max(trace[bin], previous / gain);
      }
    }
    const start = [0.45, 0.9, 0.98][pass],
      span = [0.45, 0.08, 0.02][pass];
    peak = inspect(x, detector, peaks, target, (n) => progress?.(start + span * n));
  }
  if (!(peak <= limit)) throw Error('The rendered true peak could not be verified.');
  return peak;
}
