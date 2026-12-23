import { fft } from '../fft';
import type { SampleSource, SamplerPatch } from './sampler';
import { sliceLimit, sliceAt } from './sampler';

export type SampleAnalysis = {
  start: number;
  end: number;
  unit: number;
  energy: Float32Array;
  peak: number;
  onsets: { frame: number; score: number }[];
  hz?: number;
};
// A short hammer or a detuned partial can bias the period estimate.
// Refine it using the phase advance of the fundamental in two shifted
// Hann windows. A weak fundamental or inconsistent phase falls back to
// the time-domain estimate rather than inferring a missing component.
function refinePitch(input: Float32Array, first: number, end: number, rate: number, strong: number, hz: number) {
  const period = rate / hz;
  const stride = Math.min(Math.floor(0.03 * rate), Math.ceil(4 * period));
  const length = Math.min(Math.ceil(0.1 * rate), Math.ceil(Math.max(8 * period, 0.048 * rate)), end - first - stride);
  if (length < 5 * period) return hz;
  const start = Math.min(end - length - stride, strong + Math.round(0.036 * rate));
  const phase = (2 * Math.PI * hz) / rate;
  const cos = Math.cos(phase),
    sin = Math.sin(phase);
  const hann = (2 * Math.PI) / (length - 1),
    wc = Math.cos(hann),
    ws = Math.sin(hann);
  let c = 1,
    s = 0,
    u = 1,
    v = 0;
  let ax = 0,
    ay = 0,
    bx = 0,
    by = 0,
    total = 0;
  for (let i = 0; i < length; i++) {
    const w = 1 - u;
    const a = input[start + i] * w,
      b = input[start + i + stride] * w;
    ax += a * c;
    ay -= a * s;
    bx += b * c;
    by -= b * s;
    total += a * a + b * b;
    const x = c * cos - s * sin,
      y = u * wc - v * ws;
    s = s * cos + c * sin;
    c = x;
    v = v * wc + u * ws;
    u = y;
  }
  if (total < 1e-10 || Math.min(ax * ax + ay * ay, bx * bx + by * by) < length * total * 0.004) return hz;
  const angle = Math.atan2(ax * by - ay * bx, ax * bx + ay * by);
  const offset = (angle - phase * stride) / (2 * Math.PI);
  const refined = hz + ((offset - Math.round(offset)) * rate) / stride;
  return Math.abs(refined - hz) < 0.018 * hz ? refined : hz;
}

// Cumulative mean normalized difference with parabolic refinement. Require
// agreement across multiple high-energy windows to avoid naming noise.
function pitch(input: Float32Array, start: number, end: number, rate: number, strong: number) {
  const stride = Math.max(1, Math.floor(rate / 12000)),
    sr = rate / stride;
  const n = Math.min(Math.floor(sr * 0.042), Math.floor((end - start) / stride / 2));
  if (n < sr / 120) return;
  const maxLag = Math.min(n - 1, Math.ceil(sr / 32)),
    minLag = Math.max(2, Math.floor(sr / 1600));
  const difference = new Float64Array(maxLag + 1);
  const candidates: number[] = [];
  for (const sec of [0, 0.018, 0.045, 0.08, 0.135]) {
    const offset = Math.max(start, Math.min(end - 2 * n * stride, Math.round(strong + sec * rate)));
    const x = new Float64Array(2 * n);
    for (let i = 0; i < 2 * n; i++) {
      let sum = 0;
      for (let j = 0; j < stride; j++) sum += input[offset + i * stride + j];
      x[i] = sum / stride;
    }
    let running = 0;
    difference[0] = 1;
    for (let lag = 1; lag <= maxLag; lag++) {
      let delta = 0;
      for (let i = 0; i < n; i++) {
        const d = x[i] - x[i + lag];
        delta += d * d;
      }
      running += delta;
      difference[lag] = running > 1e-10 ? (delta * lag) / running : 1;
      if (
        lag > minLag &&
        difference[lag - 1] < 0.16 &&
        difference[lag - 1] < difference[lag] &&
        difference[lag - 2] >= difference[lag - 1]
      ) {
        const z = difference[lag - 2] - 2 * difference[lag - 1] + difference[lag];
        const refined = lag - 1 + (0.5 * (difference[lag - 2] - difference[lag])) / Math.max(z, 1e-12);
        // Fit several periods at the original rate so high notes do
        // not inherit a pitch bias from the coarser lag grid.
        const cycles = Math.max(1, Math.min(5, Math.floor((n - 2) / refined)));
        const center = Math.round(refined * cycles * stride);
        let before = 0,
          here = 0,
          after = 0;
        const count = Math.min(n * stride, end - offset - center - 1);
        for (let i = offset; i < offset + count; i++) {
          const v = input[i],
            k = i + center;
          before += (v - input[k - 1]) ** 2;
          here += (v - input[k]) ** 2;
          after += (v - input[k + 1]) ** 2;
        }
        const correction = (0.5 * (before - after)) / Math.max(before - 2 * here + after, 1e-12);
        candidates.push(Math.abs(correction) < 1 ? (rate * cycles) / (center + correction) : sr / refined);
        break;
      }
    }
  }
  if (candidates.length < 3) return;
  candidates.sort((a, b) => a - b);
  const median = candidates[Math.floor(candidates.length / 2)];
  if (candidates.filter((c) => Math.abs(Math.log2(c / median)) < 0.035).length >= 3)
    return refinePitch(input, start, end, rate, strong, median);
}

// Search each cut independently. Strongest short-time energy locates
// the pitched attack even if a cut begins with silence or only one
// channel carries the note. Skip noise and leave manual roots intact.
export function inspectTuning(planes: Float32Array[], rate: number, edges: number[]) {
  const window = Math.round(rate * 0.012);
  return edges.slice(0, -1).map((first, i) => {
    const end = edges[i + 1];
    let energy = 1e-9,
      strong = first,
      signal: Float32Array;
    for (const plane of planes) {
      for (let j = first; j < end; j += window) {
        const stop = Math.min(j + window, end);
        let sum = 0;
        for (let k = j; k < stop; k++) sum += plane[k] * plane[k];
        if (sum > energy) {
          strong = j;
          signal = plane;
          energy = sum;
        }
      }
    }
    const hz = signal && pitch(signal, first, end, rate, strong);
    if (!hz) return null;
    const key = 69 + 12 * Math.log2(hz / 440);
    if (key < 0 || key > 127) return null;
    const root = Math.round(key);
    return { root, correction: Math.round((root - key) * 1000) / 10 || 0 };
  });
}

export function inspectSample(planes: Float32Array[], rate: number, start: number, end: number): SampleAnalysis {
  const unit = Math.max(1, Math.round(rate * 0.0015));
  const energy = new Float32Array(Math.ceil((end - start) / unit));
  let peak = 0,
    strong = 0,
    rms = 0,
    left = 0,
    right = 0;
  const a = planes[0],
    b = planes[1] ?? a;
  for (let k = 0; k < energy.length; k++) {
    const from = start + k * unit,
      to = Math.min(end, from + unit);
    let l = 0,
      r = 0;
    for (let j = from; j < to; j++) {
      const x = a[j],
        y = b[j];
      peak = Math.max(peak, Math.abs(x), Math.abs(y));
      l += x * x;
      r += y * y;
    }
    left += l;
    right += r;
    const e = (energy[k] = Math.sqrt(Math.max(l, r) / (to - from)));
    if (e > rms) {
      rms = e;
      strong = from;
    }
  }
  const onsets: SampleAnalysis['onsets'] = [];
  if (peak < 1e-8) return { start, end, unit, energy, peak, onsets };
  const signal = right > left ? b : a;
  const hz = pitch(signal, start, end, rate, strong);
  // Combine log-compressed positive spectral flux with the attack in
  // stereo energy. Processing the louder plane avoids cancellation.
  const stride = Math.max(1, Math.round(rate / 22050));
  const size = rate / stride < 16000 ? 256 : 512,
    hop = Math.round(rate * 0.005);
  const frames = Math.ceil((end - start) / hop);
  const flux = new Float32Array(frames),
    window = new Float32Array(size);
  const re = new Float64Array(size),
    im = new Float64Array(size),
    prev = new Float64Array(size / 2);
  const norm = 180 / (size * peak * stride);
  for (let i = 0; i < size; i++) window[i] = norm * (1 - Math.cos((2 * Math.PI * i) / size));
  let max = 1e-7;
  for (let k = 0; k < frames; k++) {
    const base = start + hop * k;
    for (let j = 0; j < size; j++) {
      const at = base + (j - size / 2) * stride;
      let x = 0;
      if (at >= start && at + stride <= end) for (let s = 0; s < stride; s++) x += signal[at + s];
      re[j] = window[j] * x;
    }
    im.fill(0);
    fft(re, im);
    let sum = 0;
    for (let j = 1; j < size / 2; j++) {
      const v = Math.log1p(Math.sqrt(re[j] * re[j] + im[j] * im[j]));
      const d = v - prev[j];
      if (d > 0) sum += d * d * (1 + j / size);
      prev[j] = v;
    }
    const q = Math.round((k * hop) / unit);
    let lift = 0;
    for (let i = Math.max(0, q - 5); i <= q + 4 && i < energy.length; i++)
      lift = Math.max(lift, energy[i] - (energy[i - 4] || 0));
    flux[k] = Math.sqrt(sum) + (lift * 1.8) / rms;
    max = Math.max(max, flux[k]);
  }
  for (let k = 1; k < frames; k++) {
    const value = flux[k];
    if (value < max * 0.008 || value < flux[k - 1] || value <= (flux[k + 1] ?? 0)) continue;
    let background = 0,
      n = 0;
    for (let j = Math.max(0, k - 24); j <= Math.min(frames - 1, k + 24); j++)
      if (Math.abs(k - j) > 3) {
        background += flux[j];
        n++;
      }
    const score = (value - (background / Math.max(1, n)) * 1.45) / max;
    if (score < 0.008) continue;
    const q = Math.round((k * hop) / unit);
    let diff = 0,
      edge = Math.min(energy.length - 1, q);
    for (let i = Math.max(0, q - 7); i <= q + 9 && i < energy.length; i++) {
      const d = energy[i] - (energy[i - 1] || 0);
      if (d > diff) {
        diff = d;
        edge = i;
      }
    }
    if (diff > 0 && edge > 0 && energy[edge - 1] > 0.04 * diff) edge--;
    onsets.push({ frame: start + edge * unit, score });
  }
  return { start, end, unit, energy, peak, onsets, hz };
}

export function nearZero(s: SampleSource, frame: number, lo = 0, hi = s.frames - 1) {
  const start = Math.max(lo, Math.round(frame - s.rate * 0.002)),
    end = Math.min(hi, Math.round(frame + s.rate * 0.002));
  const [l, r = l] = s.planes;
  let best = Math.max(lo, Math.min(hi, Math.round(frame))),
    score = Infinity;
  for (let i = start; i <= end; i++) {
    const magnitude = Math.abs(l[i]) + Math.abs(r[i]);
    const value = magnitude + (Math.abs(frame - i) / s.rate) * 3;
    if (value < score) {
      score = value;
      best = i;
    }
  }
  return best;
}
export const cutMethods = { transients: 'Transients', silence: 'Silence', beats: 'Beats', equal: 'Equal parts' };
export type Cuts = {
  method: keyof typeof cutMethods;
  sensitivity: number;
  gap: number;
  count: number;
  threshold: number;
  beats: number;
  snap: boolean;
};
export const cutDefaults: Cuts = {
  method: 'transients',
  sensitivity: 65,
  gap: 75,
  count: 16,
  threshold: -44,
  beats: 1,
  snap: true,
};

export function sampleCuts(s: SampleSource, p: SamplerPatch, o: Cuts, bpm: number, info?: SampleAnalysis) {
  const { start, end } = p,
    max = Math.min(sliceLimit, end - start);
  const gap = Math.max(1, Math.round((o.gap * s.rate) / 1000));
  const marks = [start];
  if (o.method === 'beats' || o.method === 'equal') {
    const period = o.method === 'beats' ? (s.rate * 60 * o.beats) / bpm : (end - start) / Math.min(o.count, max);
    for (let i = 1; i < max; i++) {
      const at = start + Math.round(i * period);
      if (at >= end) break;
      marks.push(at);
    }
  } else if (info) {
    if (o.method === 'transients') {
      const threshold = 0.008 + 0.58 * (1 - o.sensitivity / 100) ** 2;
      for (const e of [...info.onsets].sort((a, b) => b.score - a.score)) {
        if (e.score < threshold || marks.length >= max) break;
        if (e.frame < start || e.frame > end - gap || marks.some((f) => Math.abs(f - e.frame) < gap)) continue;
        marks.push(e.frame);
      }
    } else {
      const threshold = 10 ** (o.threshold / 20);
      let quiet = 0;
      for (let j = 0; j < info.energy.length && marks.length < max; j++) {
        if (info.energy[j] < threshold) {
          quiet += info.unit;
          continue;
        }
        const frame = info.start + j * info.unit;
        if (quiet >= gap && frame - start >= gap && frame < end) marks.push(frame);
        quiet = 0;
      }
    }
  }
  marks.sort((a, b) => a - b);
  return marks.map((frame, i) =>
    sliceAt(
      !o.snap || !i
        ? frame
        : nearZero(
            s,
            frame,
            1 + Math.floor((frame + marks[i - 1]) / 2),
            Math.floor((frame + (marks[i + 1] ?? end) - 1) / 2),
          ),
    ),
  );
}
