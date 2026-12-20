import { mapTime, type Point } from './warp';
import { fft, inverseFft } from '../fft';

export type Passage = { start: number; end: number };
export type Offset = { passages?: Passage[]; seconds: number; score: number; map?: Point[]; overlap?: number };
export type Search = {
  center: number;
  radius: number;
  overlap: number;
  fit: number;
  stretch: number;
  spacing: number;
};
export const exactSearch: Search = { center: 0, radius: 0, overlap: 45, fit: 35, stretch: 0, spacing: 160 };
export const vocalSearch: Search = { ...exactSearch, fit: 50, stretch: 20, spacing: 140 };
export type Alignment = {
  reference: number;
  offsets: Record<number, Offset>;
  options?: Search;
  choices?: Record<number, Offset[]>;
};
export type AudioSlice = { x: Float32Array; rate: number };

export function offsetBetween(match: Alignment | null, from: number, to: number) {
  const a = match?.offsets[from],
    b = match?.offsets[to];
  return a && b ? b.seconds - a.seconds : 0;
}

// The editor stays in source seconds. Each track plays on a shared
// clock, with the initial offset kept separate from the elastic warp.
export function correspondingTime(match: Alignment | null, from: number, to: number, seconds: number) {
  const a = match?.offsets[from],
    b = match?.offsets[to];
  if (!a || !b) return seconds;
  return mapTime(b.map, mapTime(a.map, seconds) + b.seconds - a.seconds, true);
}

export function inRange(seconds: number, options: Search) {
  return !options.radius || Math.abs(seconds - options.center) <= options.radius + 1e-8;
}

export function ranked<T extends Offset>(matches: T[], gap: number, count: number) {
  const result: T[] = [];
  for (const item of matches.sort((a, b) => b.score - a.score)) {
    if (result.every((r) => Math.abs(r.seconds - item.seconds) > gap)) result.push(item);
    if (result.length === count) break;
  }
  return result;
}

// Compare transients at 4 ms resolution first. The logarithmic energy
// difference is substantially less sensitive to mastering gain than raw PCM.
function onsets({ x, rate }: AudioSlice, hz: number) {
  const result = new Float32Array(Math.floor((x.length * hz) / rate));
  let last = 0,
    p = 0;
  for (let j = 0; j < result.length; j++) {
    const end = Math.floor(((j + 1) * rate) / hz);
    let power = 0;
    for (; p < end; p++) power += x[p] * x[p];
    const value = Math.log(1 + ((power * hz) / rate) * 1e6);
    if (j) result[j] = Math.tanh((value - last) * 0.6);
    last = value;
  }
  return result;
}
function prefix(x: Float32Array) {
  const sum = new Float64Array(x.length + 1);
  for (let i = 0; i < x.length; i++) sum[i + 1] = sum[i] + x[i] ** 2;
  return sum;
}

function coarse(a: Float32Array, b: Float32Array, hz: number, options: Search) {
  const n = 2 ** Math.ceil(Math.log2(a.length + b.length));
  const ar = new Float64Array(n),
    ai = new Float64Array(n),
    br = new Float64Array(n),
    bi = new Float64Array(n);
  ar.set(a);
  br.set(b);
  fft(ar, ai);
  fft(br, bi);
  for (let k = 0; k < n; k++) {
    const r = ar[k] * br[k] + ai[k] * bi[k];
    ai[k] = ar[k] * bi[k] - ai[k] * br[k];
    ar[k] = r;
  }
  inverseFft(ar, ai);
  const ap = prefix(a),
    bp = prefix(b),
    shorter = Math.min(a.length, b.length);
  const min = Math.max(Math.ceil(hz * 0.18), Math.floor((shorter * options.overlap) / 100));
  const candidates: Offset[] = [];
  for (let lag = min - a.length; lag <= b.length - min; lag++) {
    if (options.radius && Math.abs(lag / hz - options.center) > options.radius + 1 / hz) continue;
    const i = Math.max(0, -lag),
      j = Math.max(0, lag);
    const overlap = Math.min(a.length - i, b.length - j);
    const energy = (ap[i + overlap] - ap[i]) * (bp[j + overlap] - bp[j]);
    if (energy < 1e-9) continue;
    const score = (ar[(lag + n) % n] / Math.sqrt(energy)) * Math.sqrt(overlap / shorter);
    if (score > 0.025) candidates.push({ seconds: lag / hz, score });
  }
  return ranked(candidates, 0.08, 4);
}

// Refine against several distributed, high-energy excerpts on a common
// sample grid. Absolute correlation also works for polarity-inverted mixes.
function refine(a: AudioSlice, b: AudioSlice, prediction: number, hz: number, radius: number) {
  const first = Math.max(0, -prediction),
    last = Math.min(a.x.length / a.rate, b.x.length / b.rate - prediction);
  const step = Math.max(0.02, (last - first) / 36),
    length = Math.min(step, 0.18);
  const samples = Math.floor(length * hz);
  const candidates: { time: number; energy: number }[] = [];
  for (let t = first; t + length <= last; t += step) {
    let energy = 0;
    for (let j = 0; j < samples; j += 8) energy += a.x[Math.floor((t + j / hz) * a.rate)] ** 2;
    candidates.push({ time: t, energy });
  }
  const read = ({ x, rate }: AudioSlice, time: number, n: number) =>
    Float32Array.from({ length: n }, (_, i) => {
      const at = (time + i / hz) * rate,
        k = Math.floor(at);
      // Low-pass before decimating, so a fractional 8 kHz lag still
      // correlates on broadband material rather than aliasing to noise.
      const size = Math.max(1, Math.round(rate / hz));
      let sum = 0;
      for (let j = 0; j < size; j++) sum += (x[k + j] ?? 0) * (1 - at + k) + (x[k + j + 1] ?? 0) * (at - k);
      return sum / size;
    });
  const windows = candidates
    .sort((a, b) => b.energy - a.energy)
    .slice(0, 6)
    .map(({ time }) => ({
      ref: read(a, time, samples),
      other: read(b, time + prediction - radius / hz, samples + 2 * radius),
    }));
  let score = 0,
    seconds = prediction;
  for (let lag = -radius; lag <= radius; lag++) {
    let xy = 0,
      xx = 0,
      yy = 0;
    for (const { ref, other } of windows)
      for (let i = 0; i < samples; i++) {
        const x = ref[i],
          y = other[i + radius + lag];
        xy += x * y;
        xx += x * x;
        yy += y * y;
      }
    const corr = Math.abs(xy) / Math.sqrt(xx * yy + 1e-18);
    if (corr > score) {
      score = corr;
      seconds = prediction + lag / hz;
    }
  }
  return { seconds, score };
}

export function fixedOffsets(ref: AudioSlice, other: AudioSlice, options: Search): Offset[] {
  const duration = Math.max(ref.x.length / ref.rate, other.x.length / other.rate);
  const shorter = Math.min(ref.x.length / ref.rate, other.x.length / other.rate);
  if (shorter < 0.2) return [];
  const hz = Math.max(1, Math.min(250, Math.floor(500000 / duration)));
  const results: Offset[] = [];
  for (const candidate of coarse(onsets(ref, hz), onsets(other, hz), hz, options)) {
    const rate = other.rate;
    const guess = Math.round(candidate.seconds * rate) / rate;
    const rough = refine(ref, other, guess, 8000, Math.ceil((8000 * 2) / hz));
    const best = refine(ref, other, Math.round(rough.seconds * rate) / rate, rate, Math.ceil(rate / 8000) + 2);
    const match = best.score >= 0.35 ? best : candidate.score >= 0.45 ? candidate : null;
    if (!match || !inRange(match.seconds, options) || match.score * 100 + 1e-7 < options.fit) continue;
    const overlap =
      Math.min(ref.x.length / ref.rate, other.x.length / other.rate - match.seconds) + Math.min(0, match.seconds);
    if (overlap + 1 / rate >= (shorter * options.overlap) / 100) results.push({ ...match, overlap });
  }
  return ranked(results, 0.08, 3);
}

export function align(ref: AudioSlice, other: AudioSlice): Offset | null {
  return fixedOffsets(ref, other, exactSearch)[0] ?? null;
}
