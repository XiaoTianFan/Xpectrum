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

// Sum by parts twice. Each FIR is exactly a line through the centre
// samples plus weighted second differences. For example, x[-1] is
// 2*x[0] - x[1] + (x[1] - 2*x[0] + x[-1]). Sum the absolute weights
// to bound the residual with the maximum curvature in the entire halo.
// This is particularly tight on bass and smooth, loud passages.
let centreWeight = 0,
  curvatureWeight = 0;
for (const kernel of bank) {
  let left = 0,
    right = 0,
    lMoment = 0,
    rMoment = 0,
    weight = 0;
  for (let i = 0; i < kernel.length / 2; i++) {
    lMoment += left;
    rMoment += right;
    weight += Math.abs(lMoment) + Math.abs(rMoment);
    left += kernel[i];
    right += kernel[kernel.length - 1 - i];
  }
  const shift = lMoment - rMoment;
  centreWeight = Math.max(centreWeight, Math.abs(left + shift) + Math.abs(right - shift));
  curvatureWeight = Math.max(curvatureWeight, weight);
}

type Exports = {
  memory: WebAssembly.Memory;
  skip(): number;
  input(): number;
  output(): number;
  detail(): number;
  filters(): number;
  padding(): number;
  detect(bins: number, phases: number): void;
};
export type Detector = {
  samples: Float32Array;
  skip: Uint8Array;
  // Current detector batch only, indexed by source sample.
  detail: Float32Array;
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
    detail: new Float32Array(memory, wasm.detail(), block),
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
  const skip = new Uint8Array(block / step),
    detail = new Float32Array(block);
  return {
    samples,
    skip,
    detail,
    measure(bins) {
      for (let b = 0; b < bins; b++) {
        if (skip[b]) continue;
        let max = 0;
        for (let i = b * step; i < (b + 1) * step; i++) max = Math.max(max, (detail[i] = at(samples, i)));
        maxima[b] = max;
      }
      return maxima;
    },
  };
}

// Loudness needs a linked maximum per control interval, whereas the
// clipper needs each over. The optional profile is local to one search
// on unmodified PCM. A second scan can reuse fully verified intervals.
type PeakGroups = { step: number; peaks: Float32Array; verifiedAt?: number };

function includePeaks(groups: PeakGroups, peaks: Float32Array) {
  const stride = groups.step / step;
  for (let j = 0, b = 0; j < groups.peaks.length; j++) {
    let peak = groups.peaks[j];
    const end = Math.min(peaks.length, b + stride);
    for (; b < end; b++) peak = Math.max(peak, peaks[b]);
    groups.peaks[j] = peak;
  }
}

export function inspect(
  x: Float32Array,
  detector: Detector,
  peaks: Float32Array,
  target = 0,
  progress?: (n: number) => void,
  events?: Corrections,
  // For a linked maximum, retain bins that can beat any earlier channel
  // or cross the processing threshold, whichever is lower.
  knownPeak = 0,
  groups?: PeakGroups,
) {
  const { samples, skip, detail } = detector;
  const n = x.length;
  const curvature = target ? new Float32Array(peaks.length) : null;
  let sampleMax = 0,
    previous = 0,
    before = 0;
  for (let b = 0; b < peaks.length; b++) {
    let max = 0,
      bend = 0;
    for (let i = b * step; i < Math.min(n, (b + 1) * step); i++) {
      max = Math.max(max, Math.abs(x[i]));
      bend = Math.max(bend, Math.abs(x[i] - 2 * previous + before));
      before = previous;
      previous = x[i];
    }
    peaks[b] = max;
    sampleMax = Math.max(sampleMax, max);
    if (curvature)
      curvature[b] =
        b === peaks.length - 1 ? Math.max(bend, Math.abs(before - 2 * previous), Math.abs(previous)) : bend;
  }
  if (sampleMax === 0) return knownPeak;
  const stride = groups ? groups.step / step : 0;
  const verifiedAt = groups?.verifiedAt ?? Infinity;
  if (groups) includePeaks(groups, peaks);
  // Leave ample rounding room for 144 single-precision multiply-adds.
  let top = Math.max(sampleMax, knownPeak);
  const halo = Math.ceil(taps / 2 / step);
  for (let start = 0; start < n; start += block) {
    progress?.(start / n);
    const end = Math.min(n, start + block);
    const count = Math.ceil((end - start) / step);
    const cutoff = Math.min(top, target) * 0.999;
    let needed = false;
    for (let i = 0; i < count; i++) {
      const b = start / step + i;
      let bend = 0;
      if (curvature)
        for (let j = Math.max(0, b - halo); j <= Math.min(peaks.length - 1, b + halo); j++)
          bend = Math.max(bend, curvature[j]);
      const centre = Math.max(peaks[b], Math.abs(x[(b + 1) * step] ?? 0));
      const bound = centreWeight * centre + curvatureWeight * bend;
      // A bin below a known sample in its own group cannot change
      // that group's maximum, even if it crosses the global threshold.
      const local = groups ? groups.peaks[Math.floor(b / stride)] : 0;
      skip[i] = +(bound < cutoff || bound < 0.999 * local || local >= verifiedAt);
      if (!skip[i]) needed = true;
    }
    if (!needed) continue;
    samples.fill(0, 0, count * step + taps);
    samples.set(x.subarray(Math.max(0, start - pad), end + taps / 2), Math.max(0, pad - start));
    const measured = detector.measure(count);
    for (let b = 0; b < count; b++) {
      if (skip[b]) continue;
      const j = start / step + b;
      peaks[j] = Math.max(peaks[j], measured[b]);
      top = Math.max(top, peaks[j]);
      if (events && peaks[j] > target) {
        for (let k = b * step; k < (b + 1) * step && k + start < n; k++) {
          const p = Math.max(detail[k], Math.abs(x[start + k]));
          if (p > target) events.add(start + k, p);
        }
      }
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
  if (groups) includePeaks(groups, peaks);
  for (let j = 0; j < peaks.length; j++) top = Math.max(peaks[j], top);
  return top;
}

// Retain the exact onset of an over independently of the SIMD batch
// boundaries. At most one entry per 16 samples, even in sustained clipping.
class Corrections {
  start: Int32Array;
  span: Uint8Array;
  top: Float32Array;
  count = 0;
  constructor(size: number) {
    this.start = new Int32Array(size);
    this.span = new Uint8Array(size);
    this.top = new Float32Array(size);
  }
  add(i: number, v: number) {
    let j = this.count - 1;
    if (j < 0 || i - this.start[j] >= step) {
      j = this.count++;
      this.start[j] = i;
      this.top[j] = v;
    } else this.top[j] = Math.max(this.top[j], v);
    this.span[j] = i - this.start[j];
  }
  reader(peaks: Float32Array, n: number, rate: number) {
    // Reconstruction filters respond differently to the *phase* of a
    // sustained tone. A shallow ripple in their maximum would otherwise
    // modulate the gain. Hold just the upper edge of a stable plateau.
    const spread = 10 ** (0.28 / 20);
    const gap = Math.max(step, Math.round(rate * 0.0016));
    for (let a = 0, b = 0; a < this.count; a = b) {
      let lo = this.top[a],
        hi = lo;
      for (b = a + 1; b < this.count && this.start[b] - (this.start[b - 1] + this.span[b - 1]) <= gap; b++) {
        const v = this.top[b];
        if (Math.max(hi, v) > Math.min(lo, v) * spread) break;
        lo = Math.min(lo, v);
        hi = Math.max(hi, v);
      }
      if (b - a > 1) this.top.fill(hi, a, b);
    }
    // The outside zero-padded and mirrored filter evaluations also
    // contribute at the file edges, beyond the original sample grid.
    let j = 0;
    const edge = Math.ceil(taps / 2 / step) * step;
    return (i: number) => {
      if (j < this.count && i > this.start[j] + this.span[j]) j++;
      const peak = j < this.count && i >= this.start[j] ? this.top[j] : 0;
      return i < edge || i >= n - edge ? Math.max(peak, peaks[Math.floor(i / step)]) : peak;
    };
  }
}

// Expand before smoothing. Every term in the triangular average then
// covers the original over and, for true peak, the entire detector FIR.
// A sliding maximum and two box filters keep scratch independent of length.
export function smoothCeiling(
  x: Float32Array,
  ceiling: number,
  rate: number,
  peakAt: (j: number) => number,
  trace: Float32Array,
  stride: number,
  guard = 0,
) {
  const w = Math.max(3, Math.round(rate * (guard ? 0.0013 : 0.00088)));
  const radius = w - 1 + guard,
    size = 2 * radius + 1;
  const queue = new Int32Array(size),
    amplitude = new Float32Array(size);
  const first = new Float64Array(w),
    second = new Float64Array(w);
  let a = 0,
    b = 0,
    top = 0,
    head = 0,
    tail = 0,
    last = -Infinity,
    bin = -1,
    previous = 1;
  for (let j = 0; j < x.length + 2 * radius - guard; j++) {
    const i = j - 2 * radius + guard;
    if (head < tail && queue[head % size] < i - guard) head++;
    const peak = j < x.length ? peakAt(j) : 0;
    if (peak > ceiling) {
      while (head < tail && amplitude[(tail - 1) % size] <= peak) tail--;
      last = j;
      amplitude[tail % size] = peak;
      queue[tail++ % size] = j;
    }
    const e = head < tail ? 1 - ceiling / amplitude[head % size] : 0;
    const slot = j % w;
    a += e - first[slot];
    first[slot] = e;
    b += a - second[slot];
    second[slot] = a;
    // Reset roundoff once both box filters have fully drained. Do not
    // even rewrite clean samples beyond the support of a correction.
    if (i > last + 2 * radius - guard) a = b = 0;
    if (i >= 0) {
      if (b > 0 && x[i]) {
        const gain = 1 - b / (w * w);
        x[i] = Math.max(-ceiling, Math.min(ceiling, x[i] * gain));
        const next = Math.floor(i / stride);
        if (next !== bin) {
          bin = next;
          previous = Math.max(1, trace[bin]);
        }
        trace[bin] = Math.max(trace[bin], previous / gain);
      }
      top = Math.max(top, Math.abs(x[i]));
    }
  }
  return top;
}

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
  const events = new Corrections(peaks.length);
  const target = limit * 10 ** (-0.075 / 20);
  const measure = (start: number, span: number) => {
    events.count = 0;
    return inspect(x, detector, peaks, target, (n) => progress?.(start + span * n), events);
  };
  let peak = measure(0, 0.45);
  // A change of gain can expose a new intersample peak. Verify on the
  // actual stored PCM; retain the uniform final guard for pathological inputs.
  for (let pass = 0; peak > limit && pass < 3; pass++) {
    const read = pass === 2 ? () => peak : events.reader(peaks, x.length, rate);
    smoothCeiling(x, target, rate, read, trace, stride, taps / 2);
    peak = measure([0.45, 0.9, 0.98][pass], [0.45, 0.08, 0.02][pass]);
  }
  if (!(peak <= limit)) throw Error('The rendered true peak could not be verified.');
  return peak;
}
