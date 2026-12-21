import type { Measurements } from './measurements';
import { BINS, WINDOW_SIZE, HOP_SIZE, type Kernel } from '../dsp/kernel';
import { Frames, batchSize, type Spectrum } from './frames';
import type { Progress } from './repair';
import type { Dereverb } from './envelope';

export const roomSpacing = (rate: number) => (rate < 13000 ? 4 : rate < 28000 ? 2 : 1);
const unit = (n: number) => Math.min(1, Math.max(0, n));

// Solve a diagonally loaded complex Hermitian normal equation in place.
// Only the upper triangle is needed. Its last column holds the right-hand
// side and then the solution, in the convention y = sum(g_j x_{t-j}).
function solve(r: Float64Array, i: Float64Array, n: number) {
  const cols = n + 1;
  for (let j = 0; j < n; j++) {
    const row = j * cols,
      inv = 1 / r[row + j];
    for (let h = j + 1; h <= n; h++) {
      r[row + h] *= inv;
      i[row + h] *= inv;
    }
    for (let k = j + 1; k < n; k++) {
      const a = r[row + k] / inv,
        b = -i[row + k] / inv;
      for (let h = k; h <= n; h++) {
        r[k * cols + h] -= a * r[row + h] - b * i[row + h];
        i[k * cols + h] -= a * i[row + h] + b * r[row + h];
      }
    }
  }
  for (let j = n - 1; j >= 0; j--) {
    const row = j * cols;
    for (let k = j + 1; k < n; k++) {
      const a = r[k * cols + n],
        b = i[k * cols + n];
      r[row + n] -= a * r[row + k] - b * i[row + k];
      i[row + n] -= a * i[row + k] + b * r[row + k];
    }
  }
}

// Fit on a bounded set of contiguous passages, preserving actual delays
// within each. Both channels contribute observations to the same filter.
// This is a single, regularized weighted prediction error (WPE) fit.
function identify(
  { planes, kernel, progress }: { planes: Float32Array[]; kernel: Kernel; progress: Progress },
  bins: number,
  lag: number,
  stride: number,
  taps: number,
  spacing: 1 | 2 | 4,
  ..._correction: number[]
) {
  const context = lag + (taps - 1) * stride;
  const count = Math.floor((planes[0].length * spacing - WINDOW_SIZE) / HOP_SIZE) + 1;
  // At high sample rates 768 frames may cover barely two seconds. Use
  // the smaller number of fitted bins to survey a longer span. Bound the
  // complex history to 32 MiB even on large multichannel recordings.
  const frames = Math.min(
    count,
    1536,
    Math.max(768, Math.round(345600 / bins)),
    Math.floor((kernel.input.length / 3 - 4) / planes.length),
    Math.floor(4194304 / (planes.length * bins)),
  );
  if (frames - context < 140) return null;
  const sections = count <= frames ? 1 : Math.min(6, Math.floor(frames / (context + 72)));
  const span = Math.floor(frames / sections);
  const length = span * sections * planes.length;
  const re = new Float32Array(length * bins),
    im = new Float32Array(re.length);
  const batch = new Frames(kernel, spacing);
  for (let c = 0; c < planes.length; c++) {
    for (let j = 0; j < sections; j++) {
      const base = sections === 1 ? 0 : Math.round(((count - span) * j) / (sections - 1));
      for (let start = 0; start < span; start += batchSize) {
        const size = Math.min(batchSize, span - start);
        batch.read(planes[c], (BINS + (base + start) * HOP_SIZE) / spacing, size);
        for (let t = 0; t < size; t++) {
          const { r, i } = batch.bins[t];
          const p = (c * sections + j) * span + start + t;
          for (let k = 0; k < bins; k++) {
            re[k * length + p] = r[k];
            im[k * length + p] = i[k];
          }
        }
      }
      progress((0.2 * (c * sections + j + 1)) / (planes.length * sections));
    }
  }
  const cols = taps + 1;
  const m = new Float64Array(taps * cols),
    q = new Float64Array(m.length);
  const coefficients = new Float32Array(taps * bins * 2);
  const directSound = new Float32Array(bins);
  const trust = new Float32Array(bins),
    evidence = new Float32Array(bins);
  let supported = 0;
  let estimated = 0,
    observed = 0;
  const power = new Float64Array(length),
    weight = new Float64Array(length);
  for (let k = 0; k < bins; k++) {
    const off = k * length;
    let energy = 0;
    for (let p = 0; p < length; p++) {
      const r = re[off + p],
        i = im[off + p];
      power[p] = r * r + i * i;
      energy += power[p];
    }
    if (energy < 1e-10) continue;
    const floor = (energy / length) * 1e-4;
    let active = 0;
    for (let j = 0; j < length; j++) if (power[j] > 300 * floor) active++;
    const density = active / length;
    // Sparse impulse trains provide too few independent observations.
    // Sustained music provides too little separation from its own tail.
    const sparse = unit((density - 0.2) / 0.16),
      diffuse = unit((0.92 - density) / 0.27);
    m.fill(0);
    q.fill(0);
    let observations = 0,
      dry = 0,
      weighted = 0;
    for (let start = 0; start < length; start += span) {
      const end = start + span - 1;
      for (let p = start + context; p < end; p++) {
        const w = 1 / Math.max(floor, (power[p - 1] + power[p] + power[p + 1]) / 3);
        weight[p] = w;
        dry += power[p];
        weighted += power[p] * w;
        if (power[p] > floor) observations++;
      }
    }
    if (observations < 10 * taps || dry < 1e-12) continue;
    if (density > 0.17) supported++;
    if (kernel.roomCovariance) {
      const { input, output } = kernel,
        n = length + 3;
      input.set(re.subarray(off, off + length));
      input.set(im.subarray(off, off + length), n);
      input.fill(0, length, n);
      input.fill(0, n + length, n * 2);
      input.set(weight, n * 2);
      input.fill(0, n * 2 + length, n * 3);
      kernel.roomCovariance(length, lag, stride, taps);
      m.set(output.subarray(0, m.length));
      q.set(output.subarray(m.length, 2 * m.length));
    } else {
      for (let p = context; p < length; p++) {
        const w = weight[p];
        if (!w) continue;
        const pos = off + p;
        for (let j = 0; j < taps; j++) {
          const f = pos - lag - stride * j;
          const a = re[f] * w,
            b = -im[f] * w;
          const row = j * cols;
          for (let h = j; h < taps; h++) {
            const l = pos - lag - stride * h;
            m[row + h] += a * re[l] - b * im[l];
            q[row + h] += a * im[l] + b * re[l];
          }
          m[row + taps] += a * re[pos] - b * im[pos];
          q[row + taps] += a * im[pos] + b * re[pos];
        }
      }
    }
    let diagonal = 0;
    for (let j = 0; j < taps; j++) diagonal += m[j * cols + j];
    const ridge = (0.02 * diagonal) / taps + 1e-12;
    for (let j = 0; j < taps; j++) m[j * cols + j] += ridge;
    solve(m, q, taps);
    let fit = 0,
      projectionR = 0,
      projectionI = 0,
      emphasis = 0;
    for (let start = 0; start < length; start += span) {
      for (let p = start + context; p < start + span - 1; p++) {
        let u = 0,
          v = 0;
        const pos = off + p;
        for (let j = 0; j < taps; j++) {
          const l = pos - lag - stride * j,
            a = m[j * cols + taps],
            b = q[j * cols + taps];
          u += a * re[l] - b * im[l];
          v += b * re[l] + a * im[l];
        }
        fit += u * u + v * v;
        projectionR += u * re[pos] + v * im[pos];
        projectionI += v * re[pos] - u * im[pos];
        emphasis += (u * u + v * v) * weight[p];
      }
    }
    // A pitched note can be exceptionally predictable even in a dry
    // recording. Discount fits that explain a large share of direct sound
    // or lack evidence in quiet frames, where late energy should be clear.
    const strength = Math.sqrt(fit / dry),
      shared = Math.hypot(projectionR, projectionI) / dry;
    const late = Math.sqrt(emphasis / weighted);
    directSound[k] = unit((shared - 0.26) / 0.24) * unit((strength - 0.4) / 0.19);
    // A long decay does not imply a loud tail. Measure predictable
    // amplitude in well-observed bins and discount sustained pitches.
    if (k >= 4 && k < bins * 0.8) {
      estimated += Math.min(0.2, strength) * (1 - directSound[k]);
      observed++;
    }
    evidence[k] = unit((late - 0.125) / 0.14) * unit((0.32 - shared) / 0.18) * (0.3 + 0.7 * diffuse);
    trust[k] =
      sparse *
      (0.28 + 0.72 * diffuse) *
      unit((strength - 0.035) / 0.067) *
      unit((0.39 - strength) / 0.19) *
      unit((0.17 - shared) / 0.09) *
      unit((late - 0.14) / 0.095);
    for (let j = 0; j < taps; j++) {
      const idx = 2 * (k * taps + j);
      coefficients[idx] = m[j * cols + taps];
      coefficients[idx + 1] = q[j * cols + taps];
    }
    if (!(k % 32)) progress(0.2 + (0.8 * k) / bins);
  }
  // An isolated reflection has a common delay across many unrelated
  // frequencies. Its fitted phase progresses at a consistent rate from
  // bin to bin. A single repeated note is insufficient evidence.
  for (let j = 0; j < taps; j++) {
    let r = 0,
      i = 0,
      n = 0;
    for (let k = 1; k < bins; k++) {
      const b = (k * taps + j) * 2,
        a = b - 2 * taps;
      const u = coefficients[a],
        v = coefficients[a + 1],
        x = coefficients[b],
        y = coefficients[b + 1];
      const w = Math.sqrt((u * u + v * v) * (x * x + y * y));
      if (w < 0.0016) continue;
      r += (u * x + v * y) / w;
      i += (u * y - v * x) / w;
      n++;
    }
    const shared = unit((Math.hypot(r, i) / Math.max(1, n) - 0.83) / 0.12) * unit((n / bins - 0.14) / 0.2);
    if (!shared) continue;
    for (let k = 0; k < bins; k++) {
      const idx = (k * taps + j) * 2,
        a = coefficients[idx],
        b = coefficients[idx + 1];
      const magnitude = a * a + b * b;
      let e = 0;
      for (let h = 0; h < taps; h++) {
        const z = (k * taps + h) * 2;
        e += coefficients[z] ** 2 + coefficients[z + 1] ** 2;
      }
      const echo = shared * unit((magnitude / (e + 1e-18) - 0.23) / 0.35) * unit((magnitude - 0.0004) / 0.008);
      trust[k] = Math.max(trust[k], echo);
      evidence[k] = Math.max(evidence[k], echo);
    }
  }
  return { coefficients, trust, evidence, supported, directSound, predicted: estimated / Math.max(1, observed) };
}

// Limit the predictive pass to the frequencies resolved by a compact
// filter. The envelope pass still covers the entire audible spectrum.
export function roomPrediction(
  planes: Float32Array[],
  rate: number,
  opt: Dereverb,
  kernel: Kernel,
  progress: Progress,
  learned = false,
  cache?: Measurements,
  corrected = false,
) {
  const spacing = roomSpacing(rate);
  const bins = Math.min(BINS / spacing, Math.ceil((10800 * WINDOW_SIZE) / (rate * spacing)));
  const framesPerSecond = (rate * spacing) / HOP_SIZE;
  // One hop shares 75% of the window and fits the dry signal itself.
  const lag = Math.max(2, Math.round(opt.early * 0.001 * framesPerSecond));
  const stride = Math.max(1, Math.round(framesPerSecond * 0.009));
  const taps = Math.max(4, Math.min(10, Math.round((0.084 * framesPerSecond) / stride)));
  // The immutable source and lag determine the fit. If the input has
  // already had an echo removed, include every variable of that filter.
  const survey = { planes, kernel, progress };
  const model = cache
    ? cache.read(
        1,
        identify,
        survey,
        bins,
        lag,
        stride,
        taps,
        spacing,
        ...(corrected ? [opt.early, opt.decay, opt.sensitivity] : []),
      )
    : identify(survey, bins, lag, stride, taps, spacing);
  if (!model) return;
  const { coefficients, evidence, supported, directSound } = model;
  // Sensitivity changes this multiplier on every render. Keep the fit pristine.
  const trust = cache ? model.trust.slice() : model.trust;
  // With many well-observed but predominantly dry bins, back off the
  // late-field model too. Sparse recordings leave the envelope fallback
  // intact. Raising sensitivity lets the user override this protection.
  const direct = 1 - unit((evidence.reduce((a, b) => a + b, 0) / bins - 0.14) / 0.27);
  const weight = unit((model.predicted - 0.085) / 0.07) * (1 - direct);
  const gentle = unit((0.098 - model.predicted) / 0.043);
  const sensitivity = learned
    ? opt.sensitivity + weight * (100 - opt.sensitivity) * 0.69 - gentle * Math.min(17, opt.sensitivity * 0.38)
    : opt.sensitivity;
  const protection = learned
    ? 1 - 0.9 * unit((0.06 - model.predicted) / 0.032) * (1 - unit((opt.sensitivity - 55) / 35))
    : 1;
  const confidence =
    protection *
    (1 - 0.93 * direct * unit((supported / bins - 0.05) / 0.16) * (1 - 0.75 * unit((sensitivity - 55) / 45)));
  for (let k = 0; k < bins; k++) trust[k] *= confidence;

  const floor = 10 ** (-opt.reduction / 20);
  const amount = ((1 - floor) / 0.75) * (0.45 + sensitivity / 100);
  const capacity = lag + (taps - 1) * stride;
  const history = planes.map(() =>
    Array.from({ length: capacity }, () => ({ r: new Float32Array(bins), i: new Float32Array(bins) })),
  );
  const tapsAt = new Int32Array(taps);
  let pos = 0;
  const re = new Float32Array(BINS + 1),
    im = new Float32Array(BINS + 1);
  function apply(spectra: Spectrum[], gain: Float64Array) {
    for (let j = 0; j < taps; j++) tapsAt[j] = (pos + capacity - lag - j * stride) % capacity;
    for (let k = 0; k < bins; k++) {
      const dry =
        1 - (1 - gain[k]) * (0.5 + 0.5 * evidence[k] - 0.48 * directSound[k] * (1 - evidence[k])) * confidence;
      re[k] = dry;
      im[k] = 0;
      if (!trust[k]) continue;
      let power = 0,
        pr = 0,
        pi = 0;
      for (let c = 0; c < spectra.length; c++) {
        const { r, i } = spectra[c];
        power += r[k] * r[k] + i[k] * i[k];
        let u = 0,
          v = 0;
        for (let j = 0; j < taps; j++) {
          const past = history[c][tapsAt[j]];
          const idx = 2 * (k * taps + j),
            a = coefficients[idx],
            b = coefficients[idx + 1];
          u += a * past.r[k] - b * past.i[k];
          v += b * past.r[k] + a * past.i[k];
        }
        pr += u * r[k] + v * i[k];
        pi += v * r[k] - u * i[k];
      }
      if (power <= 1e-14) continue;
      // A single bounded complex multiplier retains relative stereo
      // phase, polarity and balance. Never transfer a sample to silence.
      const mag = pr * pr + pi * pi;
      const scale = Math.min(
        (trust[k] * 1.31 * amount) / Math.max(power, Math.sqrt(mag) / 0.73),
        0.95 / Math.sqrt(mag + 1e-30),
      );
      const a = dry * (1 - scale * pr),
        b = -dry * scale * pi;
      const abs = Math.sqrt(a * a + b * b);
      // A reflection can cancel part of the direct signal. Allow less
      // than 1 dB of recovery, proportional to confidence in the fit.
      const ceiling = 1 + 0.11 * trust[k];
      const limit = abs > ceiling ? ceiling / abs : abs < floor ? floor / Math.max(abs, 1e-12) : 1;
      re[k] = a * limit;
      im[k] = b * limit;
    }
    if (confidence < 1) for (let k = bins; k < gain.length; k++) gain[k] = 1 - (1 - gain[k]) * confidence;
    for (let c = 0; c < spectra.length; c++) {
      const frame = history[c][pos];
      frame.r.set(spectra[c].r.subarray(0, bins));
      frame.i.set(spectra[c].i.subarray(0, bins));
    }
    pos = (pos + 1) % capacity;
  }
  return { apply, bins, re, im, sensitivity, weight, weak: model.predicted < 0.06 };
}
