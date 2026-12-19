import { BINS as B, HOP_SIZE as H } from '../dsp/kernel';
import { analyze, addDifference, spectrum, type Progress } from './repair';
import { noisePlan, noiseReading, reduction, type NoiseReading } from './noiseCurve';
import type { SampleSpan } from '../dsp/audition';

export type Denoise = {
  kind: 'denoise';
  depth: number;
  threshold: number;
  smoothing: number;
  eq: number[];
  profile?: { seconds: number; power: Float64Array[] };
};
export type Declick = { kind: 'declick'; sensitivity: number; width: number; crackle: boolean };
export type HumTrace = {
  hop: number;
  frequencies: Float32Array;
  removed: Float32Array[];
};
export type Dehum = { kind: 'dehum'; hz: number; harmonics: number; drift: number; depth: number };

// Average the power in user-marked room tone. With no print, estimate
// stationary noise using a low percentile in each bin (bounded memory).
export function noiseProfile(x: Float32Array, spans?: SampleSpan[]) {
  const frame = spectrum(),
    power = new Float64Array(B + 1);
  const ranges = spans ?? [{ start: 0, end: x.length }];
  const length = ranges.reduce((n, r) => n + r.end - r.start, 0);
  const step = Math.max(H, Math.ceil(length / (spans ? 2048 : 384)));
  const hist = spans ? null : new Uint32Array((B + 1) * 128);
  let n = 0;
  for (const { start, end } of ranges) {
    const margin = Math.min(B, Math.floor((end - start) / 2));
    for (let p = start + margin; p <= end - margin; p += step) {
      analyze(x, p, frame);
      n++;
      for (let k = 0; k <= B; k++) {
        const e = frame.r[k] ** 2 + frame.i[k] ** 2;
        if (hist) hist[k * 128 + Math.min(127, Math.max(0, Math.round(90 + 5 * Math.log10(e + 1e-20))))]++;
        else power[k] += e;
      }
    }
  }
  if (!n) throw Error('Select a sample of background noise first.');
  for (let k = 0; k <= B; k++) {
    if (!hist) power[k] /= n;
    else {
      let i = 0,
        count = hist[k * 128];
      while (count < n * 0.2 && i < 127) count += hist[k * 128 + ++i];
      // For Gaussian noise the 20th percentile is 0.223 times mean power.
      power[k] = 10 ** ((i - 90) / 5) / 0.223;
    }
  }
  return power;
}

export function denoise(
  x: Float32Array,
  opt: Denoise,
  progress: Progress,
  channel = 0,
  rate = 48000,
  report?: NoiseReading[],
) {
  // A learned mono print can survive a subsequent mono-to-stereo edit.
  const profile = opt.profile?.power[channel] ?? opt.profile?.power[0] ?? noiseProfile(x);
  const plan = noisePlan(profile, opt, rate);
  const reading = report && noiseReading(profile);
  let frames = 0;
  const frame = spectrum(),
    y = x.slice(),
    power = new Float64Array(B + 1),
    gain = new Float64Array(B + 1);
  const smooth = opt.smoothing / 100;
  for (let p = -H; p < x.length + B; p += H) {
    analyze(x, p, frame);
    const { r, i } = frame;
    for (let k = 0; k <= B; k++) power[k] = r[k] ** 2 + i[k] ** 2;
    for (let k = 0; k <= B; k++) {
      const target = reduction(k, power, plan);
      // Fast opening preserves onsets. Slow closing reduces musical noise.
      const keep = p < 0 ? 0 : smooth * (target > gain[k] ? 0.18 : 0.86);
      gain[k] = target * (1 - keep) + gain[k] * keep;
      if (reading && p >= 0 && p < x.length) {
        const weight = gain[k] * gain[k];
        reading.remaining[k] += weight;
        reading.input[k] += power[k];
        reading.output[k] += power[k] * weight;
      }
      r[k] *= gain[k] - 1;
      i[k] *= gain[k] - 1;
    }
    if (p >= 0 && p < x.length) frames++;
    addDifference(y, p, frame);
    if (!(p % (H * 64))) progress(p / x.length);
  }
  if (reading) {
    for (let k = 0; k <= B; k++) reading.remaining[k] *= profile[k] / Math.max(1, frames);
    report.push(reading);
  }
  return y;
}

// Impulses have unusually large second differences compared with the
// local background on *both* sides. Group close outliers, then interpolate
// only short defects, leaving sustained attacks alone.
export function declick(x: Float32Array, rate: number, opt: Declick) {
  const limit = Math.max(1, Math.round(opt.width * 0.001 * rate));
  const block = Math.max(12, Math.round(0.001 * rate));
  const y = x.slice();
  let count = 0;
  for (const pass of opt.crackle ? [0, 1] : [0]) {
    const span = pass ? Math.min(limit, Math.ceil(rate * 0.00055)) : limit;
    const scale = (pass ? 2.8 : 5) * 2 ** ((100 - opt.sensitivity) / 35);
    const curve = (j: number) => Math.abs(y[j] - 0.5 * (y[j - 1] + y[j + 1]));
    const energy = new Float64Array(Math.ceil(x.length / block));
    for (let j = 1; j < x.length - 1; j++) energy[Math.floor(j / block)] += curve(j) / block;
    const bg = energy.map((_, i) => {
      const left = energy[Math.max(0, i - 2)],
        right = energy[Math.min(energy.length - 1, i + 2)];
      return Math.max(1e-6, left, right) * scale;
    });
    const hit = (j: number) => curve(j) > bg[Math.floor(j / block)];
    for (let j = 2; j < x.length - 3; j++) {
      if (!hit(j)) continue;
      const a = j;
      let last = j;
      while (j < x.length - 3 && j <= last + Math.max(2, Math.round(span * 0.25))) {
        if (hit(j)) last = j;
        j++;
      }
      const b = last;
      if (b - a > span + 1) continue;
      const len = b - a + 2;
      const l = y[a - 1],
        r = y[b + 1];
      const slope = Math.max(0.001, Math.abs(r - l) * 2);
      const clip = (n: number) => Math.max(-slope, Math.min(slope, n));
      const m1 = clip((l - y[a - 2]) * len),
        m2 = clip((y[b + 2] - r) * len);
      for (let h = a; h <= b; h++) {
        const t = (h - a + 1) / len;
        y[h] = l + (r - l) * t * t * (3 - 2 * t) + t * (1 - t) * ((1 - t) * m1 - t * m2);
      }
      count++;
    }
  }
  return { samples: y, count };
}

function projection(x: Float32Array, start: number, win: Float32Array, omega: number, stride: number) {
  const c = Math.cos(omega * stride),
    s = Math.sin(omega * stride);
  let re = 0,
    im = 0,
    u = 1,
    v = 0,
    w = 0;
  for (let j = Math.max(0, -start); j < Math.min(win.length, x.length - start); j += stride) {
    const z = x[start + j] * win[j];
    re += z * u;
    im += z * v;
    w += win[j];
    const next = u * c - v * s;
    v = v * c + u * s;
    u = next;
  }
  return w > 1e-10 ? [(re * 2) / w, (im * 2) / w] : [0, 0];
}

// Fit local sinusoids on overlapping Hann windows. Track a common drifting
// mains frequency using the first three harmonics, but estimate amplitude
// and phase independently in each channel.
export function dehum(planes: Float32Array[], rate: number, opt: Dehum, progress: Progress) {
  const hop = Math.round(rate * 0.32),
    length = planes[0].length;
  const win = Float32Array.from({ length: 2 * hop }, (_, j) => 0.5 - 0.5 * Math.cos((Math.PI * j) / hop));
  const depth = 1 - 10 ** (-opt.depth / 20),
    rad = (2 * Math.PI) / rate;
  const out = planes.map((x) => x.slice());
  const windows = 1 + Math.ceil(length / hop);
  const hum: HumTrace = {
    hop,
    frequencies: new Float32Array(windows),
    removed: planes.map(() => new Float32Array(windows * opt.harmonics)),
  };
  const stride = Math.max(1, Math.floor(rate / 4000));
  const steps = Math.round(opt.drift * 10);
  let low = Infinity,
    high = 0;
  for (let p = -hop; p < length; p += hop) {
    let hz = opt.hz,
      best = -1;
    if (opt.drift) {
      for (let t = -steps; t <= steps; t++) {
        const f = opt.hz + t * 0.1;
        let score = 0;
        for (const x of planes)
          for (let h = 1; h <= Math.min(3, opt.harmonics); h++) {
            const [u, v] = projection(x, p, win, rad * f * h, stride);
            score += (u * u + v * v) / h;
          }
        if (score > best) {
          hz = f;
          best = score;
        }
      }
    }
    const frame = 1 + p / hop;
    hum.frequencies[frame] = hz;
    low = Math.min(low, hz);
    high = Math.max(high, hz);
    for (let h = 1; h <= opt.harmonics && h * hz < rate / 2; h++) {
      const omega = rad * hz * h,
        c = Math.cos(omega),
        s = Math.sin(omega);
      planes.forEach((x, ch) => {
        let [u, v] = projection(x, p, win, omega, 1);
        hum.removed[ch][frame * opt.harmonics + h - 1] = depth * Math.hypot(u, v);
        const y = out[ch];
        for (let j = Math.max(0, -p); j < Math.min(win.length, length - p); j++) {
          y[p + j] -= depth * u * win[j];
          const next = u * c + v * s;
          v = v * c - u * s;
          u = next;
        }
      });
    }
    progress((p + hop) / (length + hop));
  }
  return { planes: out, hum, note: 'Tracked ' + low.toFixed(1) + '–' + high.toFixed(1) + ' Hz' };
}
