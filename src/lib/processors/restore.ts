import { GapPredictor } from './inpaint';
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
  const short = Math.min(limit, Math.ceil(rate * 0.00055));
  const block = Math.max(12, Math.round(rate * 0.001));
  const flank = Math.max(8, Math.round(rate * 0.00045));
  const y = x.slice();
  const q = (j: number) => x[j] - 0.5 * (x[j - 1] + x[j + 1]);
  const edge = (j: number) => q(j) - q(j - 1);
  const power = new Float64Array(Math.ceil(x.length / block));
  const max = new Float64Array(power.length);
  let count = 0;
  for (let b = 0; b < power.length; b++) {
    let energy = 0,
      top = 0;
    const end = Math.min(x.length - 1, (b + 1) * block);
    for (let i = Math.max(1, b * block); i < end; i++) {
      const v = q(i);
      energy += v * v;
      top = Math.max(top, Math.abs(v));
    }
    power[b] = Math.sqrt(energy / block);
    max[b] = top;
  }
  const sensitivity = 2 ** ((55 - opt.sensitivity) / 48);
  const cut = (opt.crackle ? 3.5 : 5) * sensitivity;
  const predictor = new GapPredictor(rate, Math.min(limit, 384));
  const gates = power.map((_, b) => {
    const left = power[b - 2] ?? power[b + 2] ?? 0,
      right = power[b + 2] ?? left;
    return Math.max(2e-6, Math.min(left, right), 0.15 * (left + right)) * cut;
  });
  const hit = (i: number) => Math.abs(q(i)) > gates[Math.floor(i / block)];
  // Test one boundary against both neighbouring flanks before changing
  // anything. Sudden transients often have just one "quiet" side.
  const flanks = (start: number, end: number) => {
    let left = 0,
      right = 0,
      background = 0,
      peak = 0,
      outer = 0,
      near = 0;
    for (let k = 1; k <= flank; k++) {
      const a = start - 1 - k,
        b = end + k;
      const l = a > 0 ? q(a) : 0,
        r = b < x.length - 1 ? q(b) : 0;
      if (k > flank * 0.5) outer += l * l + r * r;
      if (k <= 4) near = Math.max(near, Math.abs(l), Math.abs(r));
      left += l * l;
      right += r * r;
      background = Math.max(background, Math.abs(l), Math.abs(r));
      peak = Math.max(peak, Math.abs(x[Math.max(0, start - k)]), Math.abs(x[Math.min(x.length - 1, end + k - 1)]));
    }
    const rms = Math.sqrt(Math.max(left, right) / flank);
    const strength = sensitivity * (opt.crackle && end - start <= short ? 0.7 : 1);
    return { rms, background, peak, strength, near, floor: Math.sqrt(outer / flank) };
  };
  function fill(start: number, end: number, peak: number) {
    const guess = predictor.predict(x, start, end);
    const bound = 1.6 * peak + 1e-6;
    const n = end - start;
    for (let j = 0; j < n; j++) {
      const t = (j + 1) / (n + 1);
      const v = guess ? guess[j] : x[start - 1] + (x[end] - x[start - 1]) * t;
      y[start + j] = Math.min(bound, Math.max(-bound, v));
    }
    count++;
    return end + 1;
  }
  function pair(first: number) {
    const start = Math.abs(edge(first)) > Math.abs(edge(first + 1)) ? first : first + 1;
    const d = edge(start),
      magnitude = Math.abs(d);
    if (!magnitude || magnitude < Math.abs(edge(start - 1)) || magnitude < 0.72 * Math.abs(edge(start + 1))) return 0;
    let end = start + 1;
    const boundEnd = Math.min(x.length - 3, start + limit);
    while (end <= boundEnd && Math.abs(edge(end)) < 0.66 * magnitude) end++;
    if (end > boundEnd) return 0;
    const n = end - start;
    const e = -edge(end),
      jump = Math.min(magnitude, Math.abs(e));
    if (Math.abs(e) > 1.52 * magnitude || d * e <= 0) return 0;
    const { rms, background, peak, strength, near, floor } = flanks(start, end);
    if (jump < Math.max(2e-5, background * 2.65, rms * 9) * strength) return 0;
    if (n <= 2 && (Math.abs(d - e) > Math.max(0.075 * jump, 5 * floor) || near > Math.max(jump * 0.043, 3.3 * floor)))
      return 0;
    if (n >= 3) {
      let max = 0;
      for (let j = start + 1; j < end - 1; j++) max = Math.max(max, Math.abs(q(j)));
      if (max > jump * 0.12 || Math.abs(d - e) > 0.25 * jump) return 0;
      if (max > rms * 0.07 || !rms) {
        const mean = 0.5 * (d + e);
        const estimate = predictor.offset(x, start, end);
        const offset = Math.abs(estimate - mean) < 0.2 * jump ? estimate : mean;
        for (let j = start; j < end; j++) y[j] -= offset;
        count++;
        return end + 1;
      }
    }
    return fill(start, end, peak);
  }
  for (let i = 3; i < x.length - 4; ) {
    const bin = Math.floor(i / block);
    if (max[bin] <= gates[bin]) {
      i = (bin + 1) * block;
      continue;
    }
    if (!hit(i)) {
      i++;
      continue;
    }
    const repaired = pair(i);
    if (repaired) {
      i = repaired;
      continue;
    }
    let first = i++;
    let last = first,
      peakQ = Math.abs(q(first)),
      at = first;
    while (i < x.length - 4 && i <= last + 4) {
      const v = Math.abs(q(i));
      if (hit(i) && v > 0.012 * peakQ) {
        last = i;
        if (v > peakQ) {
          peakQ = v;
          at = i;
        }
      }
      i++;
    }
    i = last + 1;
    const strongest = pair(at) || (at > 3 ? pair(at - 1) : 0);
    if (strongest) {
      i = strongest;
      continue;
    }
    while (first < at && Math.abs(q(first)) < peakQ * 0.025) first++;
    while (last > at && Math.abs(q(last)) < peakQ * 0.025) last--;
    if (last - first > limit + 1) continue;
    // A hard glitch carries much more energy in higher-order differences
    // than an ordinary pitched attack with a similar peak amplitude.
    let a = 0,
      b = 0;
    for (let j = first; j <= last; j++) {
      const v = q(j),
        h = v - 0.5 * (q(j - 1) + q(j + 1));
      a += v * v;
      b += h * h;
    }
    if (b < a * 0.85) continue;
    const { rms, background, peak, strength } = flanks(first, last + 1);
    if (peakQ < Math.max(4e-5, background * 4, rms * 12) * strength) continue;
    // A sustained step has one isolated edge with no decaying tail.
    // Do not turn it into a click merely because its far edge is outside
    // the maximum width. Keep dropouts with more than one edge eligible.
    if (last - first === 1 && Math.abs(q(first) + q(last)) < 0.075 * peakQ) continue;
    let end = Math.min(first + limit, last + 2);
    if (
      at <= first + 2 &&
      last - first <= 4 &&
      end < x.length - 4 &&
      Math.abs(x[end] - x[first - 1]) > peakQ * 0.18 &&
      Math.abs(q(at + 1)) < peakQ * 0.18
    ) {
      // Let an isolated exponentially decaying spike settle before
      // sampling the right context.
      end = Math.min(x.length - 2, first + limit, first + Math.round(0.00064 * rate));
    }
    i = fill(first, end, peak);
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
