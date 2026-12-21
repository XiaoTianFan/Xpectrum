import type { Measurements } from './measurements';
import { fft, inverseFft } from '../fft';
import { BINS, HOP_SIZE, WINDOW_SIZE, type Kernel } from '../dsp/kernel';
import { Frames, batchSize } from './frames';
import type { Reflection } from './roomCurve';
import type { Dereverb } from './envelope';
import { roomSpacing } from './roomPrediction';
import type { Progress } from './repair';

// A distinct, broadband reflection leaves a periodic comb in the power
// spectrum. Look for its delay as an isolated peak in the real cepstrum.
// Use a short, low-rate survey only to nominate a delay. Every subsequent
// estimate and the inverse filter operate at the file's own sample rate.
function findDelay(planes: Float32Array[], rate: number, opt: Pick<Dereverb, 'early' | 'decay' | 'sensitivity'>) {
  const n = 8192,
    stride = Math.max(1, Math.round(rate / 8000)),
    sr = rate / stride;
  const lo = Math.max(1, Math.round((opt.early * sr) / 1000));
  const hi = Math.min(Math.round(Math.max(0.26, opt.decay / 2000) * sr), Math.round(0.35 * sr), Math.floor(n * 0.45));
  const width = n * stride,
    sections = Math.min(6, Math.floor(planes[0].length / width));
  if (sections < 2 || hi <= lo) return;
  const edge = Math.floor(n * 0.08);
  const re = new Float64Array(n),
    im = new Float64Array(n),
    power = new Float64Array(n);
  for (let j = 0; j < sections; j++) {
    const x = planes[j % planes.length];
    const at = Math.floor(((x.length - width) * j) / (sections - 1));
    let prev = 0,
      total = 0;
    for (let i = 0; i < n; i++) {
      let sum = 0;
      for (let h = 0; h < stride; h++) sum += x[at + i * stride + h];
      const w = Math.min(1, i / edge, (n - 1 - i) / edge);
      const v = w * (sum - 0.97 * prev);
      re[i] = v;
      total += v * v;
      prev = sum;
    }
    if (total < 1e-12) continue;
    im.fill(0);
    fft(re, im);
    for (let k = 0; k < n; k++) power[k] += (re[k] ** 2 + im[k] ** 2) / total;
  }
  for (let k = 0; k < n; k++) re[k] = Math.log(power[k] + 1e-5);
  im.fill(0);
  inverseFft(re, im);
  let best = 0,
    sq = 0,
    idx = 0;
  for (let j = lo; j <= hi; j++) {
    const d = Math.abs(re[j]);
    sq += d * d;
    if (d > best) {
      best = d;
      idx = j;
    }
  }
  let other = 0;
  for (let j = lo; j <= hi; j++) if (Math.abs(j - idx) > 3) other = Math.max(other, Math.abs(re[j]));
  const floor = Math.sqrt(Math.max(0, (sq - best * best) / (hi - lo)));
  if (best < 0.08 + 0.0009 * (55 - opt.sensitivity) || best < 10 * floor || best < 1.38 * other) return;
  return idx * stride;
}

function statistics(last: number) {
  const bins = () => new Float64Array(last + 1);
  return { energy: bins(), r: bins(), i: bins(), prevR: bins(), prevI: bins() };
}
type Stats = ReturnType<typeof statistics>;

// Fit x(t) = s(t) + H * s(t-D) in each bin. The observed energy at t-D
// already includes echoes of the earlier signal. Subtract their predicted
// power using the previous cross-spectrum before dividing. Limit outliers
// and project each iteration back onto a short, tapered impulse around D.
// This also resolves sub-sample arrivals and a gently coloured reflection.
function estimate({ energy, r, i, prevR, prevI }: Stats, radius: number) {
  const last = energy.length - 1,
    size = 2 * last;
  const re = new Float64Array(size),
    im = new Float64Array(size);
  const mean = energy.reduce((a, b) => a + b) / energy.length;
  let total = 0,
    valid = 0;
  const passes = 9;
  for (let j = 0; j < passes; j++) {
    for (let k = 5; k <= last; k++) {
      const e = energy[k],
        u = re[k],
        v = im[k];
      if (e <= mean * 1e-8) continue;
      const corrected = Math.max(0.58 * e, e - (u * prevR[k] + v * prevI[k]));
      const scale = 1 / Math.max(corrected, 1e-18, Math.sqrt(r[k] * r[k] + i[k] * i[k]) / 0.9);
      const dr = r[k] * scale - u,
        di = i[k] * scale - v;
      const h = Math.min(1, 0.19 / (Math.sqrt(dr * dr + di * di) + 1e-12));
      re[k] = u + h * dr;
      im[k] = v + h * di;
      if (k < last) {
        re[size - k] = re[k];
        im[size - k] = -im[k];
      }
      if (!j) {
        total += re[k] ** 2 + im[k] ** 2;
        valid++;
      }
    }
    inverseFft(re, im);
    re.fill(0, radius + 1, size - radius);
    im.fill(0);
    for (let k = 1; k <= radius; k++) {
      const w = Math.min(1, 1.3 * (1 + Math.cos((Math.PI * k) / radius)));
      re[k] *= w;
      re[size - k] *= w;
    }
    if (j + 1 < passes) fft(re, im);
  }
  const taps = Float64Array.from({ length: radius * 2 + 1 }, (_, i) => re[(i - radius + size) % size]);
  return { taps, energy: total / energy.length, valid: valid / energy.length };
}

function agreement(a: Float64Array, b: Float64Array) {
  let ab = 0,
    power = 0;
  for (let j = 0; j < a.length; j++) {
    const u = a[j],
      v = b[j];
    ab += u * v;
    power += u * u + v * v;
  }
  return (2 * ab) / (power + 1e-24);
}

function fit(planes: Float32Array[], kernel: Kernel, delay: number, radius: number, spacing: 1 | 2 | 4) {
  const last = BINS / spacing,
    n = WINDOW_SIZE / spacing,
    hop = HOP_SIZE / spacing;
  const total = planes[0].length,
    sections = 8;
  const size = Math.min(batchSize, Math.floor((total - 2 * delay - n) / hop / sections));
  if (size < 4) return;
  const frames = [new Frames(kernel, spacing), new Frames(kernel, spacing), new Frames(kernel, spacing)];
  const models: Float64Array[] = [];
  for (const channel of planes) {
    const data = [statistics(last), statistics(last)];
    // Compare early and late passages separately. One drum fill or a
    // delay that starts halfway through must not colour the whole track.
    for (let m = 0; m < sections; m++) {
      const p = last + 2 * delay + Math.floor(((total - 2 * delay - n - (size - 1) * hop) * m) / (sections - 1));
      for (let j = 0; j < 3; j++) frames[j].read(channel, p - delay * j, size);
      const { energy, r, i, prevR, prevI } = data[m < sections / 2 ? 0 : 1];
      for (let j = 0; j < size; j++) {
        const a = frames[0].bins[j],
          b = frames[1].bins[j],
          c = frames[2].bins[j];
        for (let k = 0; k <= last; k++) {
          energy[k] += b.r[k] * b.r[k] + b.i[k] * b.i[k];
          r[k] += a.r[k] * b.r[k] + a.i[k] * b.i[k];
          i[k] += a.i[k] * b.r[k] - a.r[k] * b.i[k];
          prevR[k] += b.r[k] * c.r[k] + b.i[k] * c.i[k];
          prevI[k] += b.i[k] * c.r[k] - b.r[k] * c.i[k];
        }
      }
    }
    if (data.every((s) => s.energy.every((v) => v < 1e-12))) continue;
    const a = estimate(data[0], radius),
      b = estimate(data[1], radius);
    const taps = a.taps.map((v, i) => 0.5 * (v + b.taps[i]));
    if (agreement(a.taps, b.taps) < 0.78 || models.some((model) => agreement(model, taps) < 0.78)) return;
    const power = taps.reduce((e, v) => e + v * v, 0);
    if ((a.valid + b.valid) * 0.5 < 0.03 || power < 0.045 * (a.energy + b.energy) || power > 0.66 ** 2) return;
    models.push(taps);
  }
  if (!models.length) return;
  return models[0].map((_, i) => models.reduce((s, m) => s + m[i], 0) / models.length);
}

type Survey = { planes: Float32Array[]; kernel: Kernel };

function measureReflection(
  { planes, kernel }: Survey,
  rate: number,
  early: number,
  decay: number,
  sensitivity: number,
) {
  const delay = findDelay(planes, rate, { early, decay, sensitivity });
  if (!delay) return null;
  const radius = Math.max(3, Math.ceil(0.0002 * rate));
  const taps = fit(planes, kernel, delay, radius, roomSpacing(rate));
  if (!taps) return null;
  // Respect the protected interval even within the fine delay search.
  const first = Math.max(0, Math.ceil((early * rate) / 1000) - delay + radius);
  if (first > 0) {
    const peak = Math.max(...taps.map(Math.abs));
    if (taps.subarray(0, first).some((t) => Math.abs(t) === peak)) return null;
    taps.fill(0, 0, first);
  }
  // Bound the gain of the feedback path at every frequency. The grid
  // is heavily oversampled relative to the short filter length.
  const re = new Float64Array(WINDOW_SIZE),
    im = new Float64Array(WINDOW_SIZE);
  re.set(taps);
  fft(re, im);
  let max = 0;
  for (let i = 0; i <= BINS; i++) max = Math.max(max, re[i] * re[i] + im[i] * im[i]);
  const scale = Math.min(1, 0.75 / Math.sqrt(max));
  for (let j = 0; j < taps.length; j++) taps[j] *= scale;
  let at = 0;
  for (let j = 1; j < taps.length; j++) if (Math.abs(taps[j]) > Math.abs(taps[at])) at = j;
  const ms = ((delay - radius + at) * 1000) / rate;
  const db = 20 * Math.log10(Math.max(1e-9, Math.abs(taps[at])));
  return { delay, radius, taps: taps.reverse(), ms, db };
}

// Return a new plane only for a verified common reflection. This buffer
// becomes the working/output buffer for the diffuse room treatment.
export function cancelReflection(
  planes: Float32Array[],
  rate: number,
  opt: Dereverb,
  kernel: Kernel,
  progress: Progress,
  found?: (tap: Reflection) => void,
  cache?: Measurements,
) {
  const survey = { planes, kernel };
  const filter = cache
    ? cache.read(0, measureReflection, survey, rate, opt.early, opt.decay, opt.sensitivity)
    : measureReflection(survey, rate, opt.early, opt.decay, opt.sensitivity);
  if (!filter) return;
  const { delay, radius, taps, ms, db } = filter;
  found?.({ ms, db });
  const d = delay + radius;
  return planes.map((x, c) => {
    const out = x.slice();
    for (let i = delay - radius; i < out.length; i++) {
      let est = 0;
      for (let j = Math.max(0, d - i); j < taps.length; j++) est += out[i - d + j] * taps[j];
      const v = x[i] - est;
      out[i] = Math.abs(v) > 1e-25 ? v : 0;
      if (!(i % 65536)) progress((c + i / out.length) / planes.length);
    }
    return out;
  });
}

// Apply the user’s reduction to the combined correction, once. Limit its
// RMS per hop and use the smaller of the two limits at a hop boundary.
// This gives continuous gain, protects muted passages (including a mute
// on just one channel), and bounds attenuation by the selected dB value.
export function mixReflection(
  dry: Float32Array[],
  wet: Float32Array[],
  reduction: number,
  hop: number,
  trace: Float32Array,
  progress: Progress,
) {
  const length = dry[0].length;
  const amount = 1 - 10 ** (-reduction / 20);
  function limit(start: number) {
    let g = amount;
    const end = Math.min(start + hop, length);
    for (let c = 0; c < dry.length; c++) {
      const x = dry[c],
        y = wet[c];
      let energy = 0,
        error = 0;
      for (let i = start; i < end; i++) {
        energy += x[i] * x[i];
        error += (x[i] - y[i]) ** 2;
      }
      if (error > energy) g = Math.min(g, amount * Math.sqrt(energy / error));
    }
    return g;
  }
  let current = limit(0),
    from = current;
  for (let j = 0; j < trace.length; j++) {
    const start = j * hop,
      end = Math.min(start + hop, length);
    const next = limit(end),
      to = Math.min(current, next);
    const slope = (to - from) / hop;
    let before = 0,
      after = 0;
    for (let c = 0; c < dry.length; c++) {
      const x = dry[c],
        y = wet[c];
      for (let i = start; i < end; i++) {
        const g = from + slope * (i - start);
        const src = x[i];
        const dst = src + g * (y[i] - src);
        before += src * src;
        after += dst * dst;
        y[i] = dst;
      }
    }
    const drop = 10 * Math.log10((before + 1e-16) / (after + 1e-16));
    trace[j] = drop >= 0.25 ? Math.min(drop, reduction) : 0;
    from = to;
    current = next;
    if (!(j % 256)) progress(end / length);
  }
  progress(1);
}
