import type { Measurements } from './measurements';
import type { Mark } from './changes';
import { lowBand, lowStride, lowTransform, subtract } from './lowBand';
import type { Trace } from './dynamics';

export type Deplosive = { kind: 'deplosive'; sensitivity: number; stress: number; frequency: number };
export const defaultDeplosive: Deplosive = { kind: 'deplosive', sensitivity: 55, stress: 70, frequency: 150 };

const clamp = (v: number) => Math.min(1, Math.max(0, v));

// Very similar low-frequency hits in the same track are often a kick
// drum or bass pattern. Verify by waveform, independently of the tempo.
function protectRepeats(low: Float32Array, sr: number, values: Float32Array, sensitivity: number) {
  const radius = Math.round(0.06 * sr);
  const shift = Math.round(0.01 * sr);
  const peaks: { start: number; end: number; at: number }[] = [];
  for (let j = 0; j < values.length; ) {
    if (values[j] < 0.05) {
      j++;
      continue;
    }
    const start = j;
    let end = j;
    while (j < values.length && j - end < 6) {
      if (values[j] > 0.05) end = j;
      j++;
    }
    let at = start * hop;
    for (let k = at + 1; k < Math.min(low.length, (end + 1) * hop); k++)
      if (Math.abs(low[k]) > Math.abs(low[at])) at = k;
    peaks.push({ at, start, end });
  }
  const best = new Float32Array(peaks.length),
    otherMatch = new Float32Array(peaks.length);
  function track(j: number, v: number) {
    if (v > best[j]) {
      otherMatch[j] = best[j];
      best[j] = v;
    } else otherMatch[j] = Math.max(otherMatch[j], v);
  }
  for (let j = 0; j < peaks.length; j++) {
    const { at } = peaks[j];
    for (let k = j + 1; k < Math.min(peaks.length, j + 13); k++) {
      const other = peaks[k].at;
      const a = Math.max(-radius, -at, shift - other),
        b = Math.min(radius, low.length - at, low.length - shift - other);
      if (b - a < radius * 0.85) continue;
      // Bound the work per candidate. First sample the lags coarsely,
      // then refine the strongest plausible hit at full resolution.
      let maximum = 0,
        offset = 0;
      for (let pass = 0; pass < 2; pass++) {
        if (pass && maximum < 0.63) break;
        const l = pass ? offset - 1 : -shift,
          h = pass ? offset + 1 : shift;
        for (let d = l; d <= h; d += pass ? 2 : 3) {
          if (d < -shift || d > shift) continue;
          let xy = 0,
            xx = 0,
            yy = 0;
          for (let i = a; i < b; i += 3) {
            const x = low[at + i],
              y = low[other + i + d];
            xy += x * y;
            xx += x * x;
            yy += y * y;
          }
          const c = Math.abs(xy) / Math.sqrt(xx * yy + 1e-20);
          if (c > maximum) {
            maximum = c;
            offset = d;
          }
        }
      }
      track(j, maximum);
      track(k, maximum);
    }
  }
  for (let j = 0; j < peaks.length; j++) {
    const { at, start, end } = peaks[j];
    let count = 0;
    for (let k = Math.max(0, j - 12); k < Math.min(j + 13, peaks.length); k++) {
      if (Math.abs(peaks[k].at - at) < sr * 6 && best[k] > 0.92 && otherMatch[k] > 0.87) count++;
    }
    // One or two marginal frames of evidence are common on pitched
    // attacks. A strong or longer burst needs much closer matches.
    let strength = 0;
    for (let i = start; i <= end; i++) strength = Math.max(strength, values[i]);
    const short = clamp(1 - ((end - start) * hop) / (sr * 0.036));
    const weak = short * clamp((16 - strength) / 7) * (1 - clamp((sensitivity - 0.55) / 0.25));
    const repetition =
      clamp((count - 1) / 2.5 + weak * 0.7) * (0.58 + 0.5 * clamp((0.045 - ((end - start) * hop) / sr) / 0.024));
    const score = Math.max(best[j] - 0.03, 0.5 * (best[j] + otherMatch[j]));
    const keep = clamp((score - 0.945 + 0.295 * repetition - 0.09 * (sensitivity - 0.55)) / 0.105);
    for (let i = start; i <= end; i++) values[i] *= (1 - keep) * (1 - weak);
  }
}

const size = 128,
  hop = 16;
// Only DC and the first four positive bins enter the detector. Sum
// symmetric samples once and obtain total power by Parseval's identity.
// The full transform is reserved for windows we actually need to change.
const cosine = Float64Array.from({ length: size }, (_, j) => Math.cos((Math.PI * 2 * j) / size));
const hann = cosine.map((v) => 0.5 - 0.5 * v);
function levels(low: Float32Array, split: number, frames: number) {
  const bass = new Float64Array(frames + 1),
    mid = new Float64Array(frames + 1),
    total = new Float64Array(frames + 1);
  const half = size / 2,
    real = new Float64Array(half),
    imag = new Float64Array(half);
  const scale = 16 / (3 * size * size);
  for (let j = 0; j < frames; j++) {
    const center = j * hop;
    let dc = low[center],
      e = dc * dc;
    for (let k = 1; k < half; k++) {
      const a = (low[center - k] ?? 0) * hann[half - k];
      const b = (low[center + k] ?? 0) * hann[half - k];
      e += a * a + b * b;
      dc += real[k] = a + b;
      imag[k] = a - b;
    }
    let sum = 0.5 * dc * dc;
    for (let bin = 1; bin <= split + 1; bin++) {
      let x = low[center],
        y = 0;
      for (let k = 1; k < half; k++) {
        const p = k * bin;
        x += real[k] * cosine[p & (size - 1)];
        y += imag[k] * cosine[(p - size / 4) & (size - 1)];
      }
      sum += x * x + y * y;
      if (bin === split) bass[j + 1] = bass[j] + sum * scale;
    }
    mid[j + 1] = mid[j] + sum * scale;
    total[j + 1] = total[j] + (e * 8) / (3 * size);
  }
  return { bass, mid, total };
}

function plosiveBands(x: Float32Array, rate: number, limit: number) {
  const { low, upper, stride, sr } = lowBand(x, rate, limit, hop);
  const split = Math.max(1, Math.round((Math.min(60, limit * 0.62) * size) / sr));
  return { low, upper, stride, sr, ...levels(low, split, upper.length) };
}

export function deplosive(
  planes: Float32Array[],
  rate: number,
  opt: Deplosive,
  progress: (n: number) => void,
  mark?: Mark,
  cache?: Measurements,
) {
  const n = planes[0].length;
  const limit = Math.min(opt.frequency, 0.43 * rate);
  const step = lowStride(rate, limit) * hop;
  const frames = Math.ceil(n / step);
  const trace: Trace = {
    step,
    scale: 24,
    values: new Float32Array(frames),
    right: planes[1] && new Float32Array(frames),
  };
  if (!opt.stress) return { trace, note: 'No reduction at zero stress.' };
  if (n < 0.075 * rate) return { trace, note: 'Too little audio to identify a plosive reliably.' };
  const gap = Math.min(Math.round((0.094 * rate) / step), Math.floor(frames / 4));
  const flank = Math.round((0.2 * rate) / step);
  const sensitivity = opt.sensitivity / 100;
  const floor = 10 ** ((-40 - 32 * sensitivity) / 10);
  const threshold = 13.5 - 12 * sensitivity,
    depth = opt.stress * 0.24;
  let peak = 0;
  // Use the louder flank as a baseline so a simple sustained bass
  // entry, release or edit boundary needn't trigger attenuation.
  function bed(x: Float64Array, j: number) {
    const a = Math.max(0, j - flank),
      b = j - gap,
      c = j + gap,
      d = Math.min(frames, j + flank);
    return Math.max(floor, b > a ? (x[b] - x[a]) / (b - a) : 0, d > c ? (x[d] - x[c]) / (d - c) : 0);
  }
  for (const [channel, x] of planes.entries()) {
    const values = channel > 1 ? new Float32Array(frames) : channel ? trace.right : trace.values;
    const { low, upper, stride, sr, bass, mid, total } = cache
      ? cache.read(channel, plosiveBands, x, rate, limit)
      : plosiveBands(x, rate, limit);
    const width = Math.min(size / 2, Math.ceil((1.75 * limit * size) / sr));

    progress((channel + 0.6) / planes.length);
    for (let j = 0; j < frames; j++) {
      const lo = bass[j + 1] - bass[j];
      const full = total[j + 1] - total[j];
      const high =
        ((upper[j - 1] ?? upper[j]) + upper[j] + 0.5 * (upper[j - 2] ?? upper[j]) + 0.5 * (upper[j + 1] ?? upper[j])) /
        3;
      // Compare independent sub-bass, bump and broad low-frequency
      // rises. A strong voiced fundamental can hide a genuine air burst
      // in the total, but should not drive the detector by itself.
      const bassRatio = lo / bed(bass, j);
      const fullRatio = full / bed(total, j);
      const sub = clamp((10 * Math.log10(bassRatio) - threshold) / 8);
      const broad = clamp((10 * Math.log10(fullRatio) - threshold) / 8);
      const proportion = lo / (full + floor);
      const contrast = clamp((10 * Math.log10(lo / (high + floor)) + 20 * sensitivity - 1) / 9);
      const weight = clamp((10 * Math.log10(full / (high + floor)) + 18 * sensitivity - 3) / 9);
      const bump = mid[j + 1] - mid[j];
      const heavy = clamp((10 * Math.log10(bump / bed(mid, j)) - threshold - 1) / 7);
      const strong = clamp((10 * Math.log10(bump / (high + floor)) + 18 * sensitivity - 2) / 10);
      const amount = Math.max(
        sub * contrast,
        heavy * strong,
        broad * weight * Math.max(clamp((proportion - 0.025) / 0.16), clamp((sensitivity - 0.6) / 0.25)),
      );
      const dominance = clamp((10 * Math.log10(bump / (full + floor)) + 10 + 10 * (sensitivity - 0.55)) / 7);
      if (amount > 0.095) values[j] = amount * 24 * Math.max(dominance, clamp((sensitivity - 0.6) / 0.3));
    }
    protectRepeats(low, sr, values, sensitivity);
    for (let i = 0; i < frames; i++) values[i] *= depth / 24;
    // Extend by two hops, then smooth on both sides in dB. Overlap
    // the masked difference only, so untouched samples remain exact.
    const hits = values.slice();
    for (let j = 0; j < frames; j++) {
      for (let k = Math.max(0, j - 2); k <= Math.min(frames - 1, j + 2); k++) values[j] = Math.max(values[j], hits[k]);
    }
    for (let j = frames - 2; j >= 0; j--) values[j] = Math.max(values[j], values[j + 1] * 0.58);
    for (let j = 1; j < frames; j++) values[j] = Math.max(values[j], values[j - 1] * 0.72);
    if (!values.some(Boolean)) {
      progress((channel + 1) / planes.length);
      continue;
    }
    const transform = lowTransform(low, size, hop);
    const mask = new Float64Array(width);
    for (let j = 0; j < frames; j++) {
      const cut = values[j];
      if (cut < 0.04 || total[j + 1] - total[j] < floor * 0.001) {
        values[j] = 0;
        continue;
      }
      const power = transform.read(j * hop);
      const lo = bass[j + 1] - bass[j];
      const base = bed(total, j);
      // Spare upper bins supported by a persistent low-frequency
      // bed. Release this protection on isolated thumps.
      const unvoiced = clamp(Math.log10((total[j + 1] - total[j]) / base) - 0.27);
      const spill = 1 - 10 ** (-cut / 20);
      for (let k = 0; k < width; k++) {
        const freq = (k * sr) / size;
        const live = power[k] + (power[k + 1] + (power[k - 1] ?? power[1])) * 0.5;
        const held =
          clamp((freq - 60) / 42) *
          clamp((base + 0.12 * live) / (lo + floor) - 0.12) *
          (1 - clamp((sensitivity - 0.6) / 0.3));
        mask[k] = spill * (1 - held * (1 - unvoiced));
      }
      transform.add(j * hop, mask);
      peak = Math.max(peak, cut);
    }
    if (values.some(Boolean)) subtract(x, transform.residual, stride, mark);
    progress((channel + 1) / planes.length);
  }
  const note = peak
    ? 'Maximum low-band reduction ' + peak.toFixed(1) + ' dB'
    : 'No plosives detected at this sensitivity.';
  return { trace, note };
}
