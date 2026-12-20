import { BINS as B, HOP_SIZE as H, WINDOW_SIZE as N, hann, javascriptKernel, type Kernel } from '../dsp/kernel';
import { batchSize, Frames } from './frames';
import type { Progress } from './repair';
import { localPower, noisePlan, noiseReading, type NoiseReading } from './noiseCurve';
import type { SampleSpan } from '../dsp/audition';

export type Denoise = {
  kind: 'denoise';
  depth: number;
  threshold: number;
  smoothing: number;
  eq: number[];
  profile?: { seconds: number; power: Float64Array[] };
};

const windowPower = hann.reduce((sum, v) => sum + v * v, 0);

// Estimate the mean noise power from the lower tail. For stationary
// Gaussian noise, STFT power is exponential. A persistent note violates
// this assumption, even if it's the quietest sound in that bin.
function stationary(hist: Uint16Array, n: number) {
  const quantile = (k: number, p: number) => {
    const goal = n * p;
    let count = 0;
    for (let j = 0; j < 256; j++) {
      const f = hist[k * 256 + j];
      if (count + f >= goal) return j - 180 + (goal - count) / f;
      count += f;
    }
    return 76;
  };
  const floor = new Float64Array(B + 1);
  for (let k = 0; k <= B; k++) {
    const lower = quantile(k, 0.2),
      upper = quantile(k, 0.7);
    const spread = upper - lower;
    floor[k] =
      lower -
      10 * Math.log10(-Math.log(0.8)) -
      Math.min(6, Math.max(0, spread - 8) * 0.25) -
      Math.max(0, 5.5 - spread) * 2;
  }
  const values = new Float64Array(81);
  function low(start: number, end: number, q: number) {
    const v = values.subarray(0, end - start);
    v.set(floor.subarray(start, end));
    v.sort();
    return v[Math.floor(q * v.length)];
  }
  // Estimate the occupied bandwidth. The silent stop-band of a codec
  // or an earlier resampling step says nothing about the recorded noise.
  let top = B;
  for (let k = 48; k < B - 48; k += 4) {
    const before = low(k - 24, k - 4, 0.35);
    if (before - low(k + 4, k + 24, 0.65) > 19 && before - low(k + 24, k + 44, 0.65) > 18) {
      top = k;
      break;
    }
  }
  const bin = (t: number) => Math.round(t * top);
  const slope = (k: number) => Math.log2(Math.hypot(Math.sin((Math.PI * k) / N), 0.02));
  const lower = low(bin(0.25), bin(0.325), 0.3),
    upper = low(bin(0.675), bin(0.75), 0.3);
  const trend = (lower - upper) / (slope(bin(0.71)) - slope(bin(0.29)));
  const tilt = Math.min(5.85, Math.max(-5, trend)) * Math.min(1, top / 540);
  const mid = Math.max(0.44, 0.78 - (0.5 * top) / B);
  const anchor = low(bin(mid - 0.038), bin(mid + 0.038), 0.31);
  const profile = new Float64Array(B + 1);
  for (let k = 0; k <= B; k++) {
    const radius = Math.min(40, Math.round(5 + Math.min(k, Math.abs(top - k)) * 0.085));
    let level = low(Math.max(0, k - radius), Math.min(k < top ? top : B + 1, k + radius + 1), 0.3) + 0.5;
    if (k < 240) {
      // Broad low-frequency humps from bass and voice must not set the
      // background level for the whole band.
      for (let d = 32; d <= Math.min(480, top - 36) - k; d *= 2) {
        const distance = k + d;
        const cap =
          low(distance, distance + 32, 0.32) +
          1.4 +
          tilt * Math.log2(Math.hypot(distance + 18, 13) / Math.hypot(k, 13));
        level = Math.min(level, cap);
      }
    }
    if (k < bin(mid - 0.05)) {
      level = Math.min(level, anchor + 0.05 + tilt * (slope(bin(mid)) - slope(k)));
    }
    profile[k] = 10 ** (level / 10);
  }
  return profile;
}

export function noiseProfile(x: Float32Array, spans?: SampleSpan[], kernel?: Kernel) {
  const frames = new Frames(kernel),
    power = new Float64Array(B + 1);
  if (spans) {
    const length = spans.reduce((n, r) => n + r.end - r.start, 0);
    const hop = Math.max(H, Math.ceil(length / 2048));
    let denom = 0;
    for (const { start, end } of spans) {
      const part = x.subarray(start, end);
      if (!part.length) continue;
      const margin = Math.min(B, Math.floor(part.length / 2));
      let weight = 1;
      if (part.length < N) {
        weight = 0;
        for (let j = 0; j < part.length; j++) weight += hann[B - margin + j] ** 2;
        weight /= windowPower;
      }
      // Read only the chosen range. A short print is zero-padded;
      // its power is normalized by the observed window energy.
      for (let p = margin; p <= part.length - margin; p += hop) {
        frames.read(part, p, 1);
        const { r, i } = frames.bins[0];
        for (let k = 0; k <= B; k++) power[k] += r[k] * r[k] + i[k] * i[k];
        denom += weight;
      }
    }
    if (!denom) throw Error('Select a sample of background noise first.');
    for (let k = 0; k <= B; k++) power[k] /= denom;
    return power;
  }
  const hist = new Uint16Array((B + 1) * 256);
  const total = Math.max(1, Math.floor((x.length - N) / H) + 1);
  const count = Math.min(384, total),
    group = total <= 384 ? batchSize : 4;
  for (let j = 0; j < count; j += group) {
    const size = Math.min(group, count - j);
    const center =
      total <= 384
        ? Math.min(B, Math.floor(x.length / 2)) + j * H
        : B + Math.floor((j * (x.length - N - H * (size - 1))) / (count - size));
    frames.read(x, center, size);
    for (let t = 0; t < size; t++) {
      const { r, i } = frames.bins[t];
      for (let k = 0; k <= B; k++) {
        const e = r[k] ** 2 + i[k] ** 2;
        hist[k * 256 + Math.min(255, Math.max(0, Math.floor(180 + 10 * Math.log10(e + 1e-20))))]++;
      }
    }
  }
  return stationary(hist, count);
}

// Decision-directed gain with a fast path for new attacks. The previous
// clean-power estimate tempers isolated peaks in the current spectrum.
function suppressor(profile: Float64Array, opt: Denoise, rate: number, report: boolean, kernel: Kernel) {
  const plan = noisePlan(profile, opt, rate);
  const reading = report ? noiseReading(profile) : undefined;
  const batch = new Frames(kernel);
  const power = new Float64Array(B + 1),
    gain = new Float64Array(B + 1);
  const smooth = opt.smoothing / 100;
  const prior = new Float64Array(B + 1);
  const multiplier = 10 ** (opt.threshold / 10);
  const inverse = profile.map((v) => 1 / (v * multiplier + 1e-20));
  const confidence = new Float64Array(B + 1);
  const prefix = new Float64Array(B + 2);
  const depth = plan.floor.map(
    (value) => Math.max(0, Math.min(1, (-20 * Math.log10(value) - 6) / 16)) * Math.min(1, smooth * 2),
  );
  function measure(frame: number, first: boolean) {
    const { r, i } = batch.bins[frame];
    for (let k = 0; k <= B; k++) {
      power[k] = r[k] ** 2 + i[k] ** 2;
      prefix[k + 1] = prefix[k] + Math.min(16, power[k] * inverse[k]);
    }
    for (let k = 0; k <= B; k++) {
      if (plan.floor[k] === 1 || !plan.threshold[k]) {
        gain[k] = 1;
        continue;
      }
      const band = localPower(power, k, smooth) / (plan.threshold[k] + 1e-20);
      const bin = power[k] * inverse[k];
      const ratio = bin * (1 - smooth) + band * smooth;
      const value = Math.max(0, ratio - 1);
      const evidence = Math.min(value + 1, prior[k]);
      const estimate = Math.max(value - 0.7, value * (1 - smooth) + smooth * evidence);
      // At high reduction settings, opening a single bin on a random
      // fluctuation can sound like a whistle. Require support from nearby
      // bins or a strong partial. Limit each bin's vote in the wider band.
      const a = Math.max(0, k - 8),
        b = Math.min(B + 1, k + 9);
      const group = (prefix[b] - prefix[a]) / (b - a);
      const wide = Math.max(group, bin / 6);
      confidence[k] += (wide - confidence[k]) * (wide > confidence[k] ? 0.75 : 0.32);
      const trust = Math.min(1, Math.max(0, (confidence[k] - 0.93) / 0.78));
      const candidate = (estimate / (1 + estimate)) * (1 - depth[k] * (1 - trust * trust));
      const target = Math.max(plan.floor[k], plan.strength[k] === 1 ? candidate : candidate ** plan.strength[k]);
      const keep = first ? 0 : smooth * (target > gain[k] ? 0.035 : 0.52);
      gain[k] = target * (1 - keep) + gain[k] * keep;
      prior[k] = ratio * candidate * candidate;
    }
  }
  function apply(frame: number, record: boolean) {
    const { r, i } = batch.bins[frame];
    for (let k = 0; k <= B; k++) {
      if (reading && record) {
        const weight = gain[k] * gain[k];
        reading.remaining[k] += weight;
        reading.input[k] += power[k];
        reading.output[k] += power[k] * weight;
      }
      r[k] *= gain[k] - 1;
      i[k] *= gain[k] - 1;
    }
  }
  return { batch, reading, measure, apply, gain, power };
}

// Link gain only where the channels share a coherent source. Operate on
// gain, never on samples: silence, polarity and hard pans stay independent.
function stereoLink(left: ReturnType<typeof suppressor>, right: ReturnType<typeof suppressor>, smooth: number) {
  const xx = new Float64Array(B + 1),
    yy = new Float64Array(B + 1),
    xy = new Float64Array(B + 1),
    yx = new Float64Array(B + 1);
  return (j: number, warm: boolean) => {
    const l = left.batch.bins[j],
      r = right.batch.bins[j];
    for (let k = 0; k <= B; k++) {
      xx[k] = 0.77 * xx[k] + left.power[k];
      yy[k] = 0.77 * yy[k] + right.power[k];
      xy[k] = 0.77 * xy[k] + l.r[k] * r.r[k] + l.i[k] * r.i[k];
      yx[k] = 0.77 * yx[k] + l.r[k] * r.i[k] - l.i[k] * r.r[k];
      const coherence = (xy[k] * xy[k] + yx[k] * yx[k]) / (xx[k] * yy[k] + 1e-20);
      if (!warm || coherence <= 0.7) continue;
      const amount = Math.min(1, (coherence - 0.7) / 0.3) * Math.min(1, 1.5 * smooth);
      const g = Math.max(left.gain[k], right.gain[k]);
      const trust = Math.min(1, Math.min(left.gain[k], right.gain[k]) * 1.4);
      left.gain[k] += amount * trust * (g - left.gain[k]);
      right.gain[k] += amount * trust * (g - right.gain[k]);
    }
  };
}

export function denoiseChannels(
  planes: Float32Array[],
  opt: Denoise,
  progress: Progress,
  rate: number,
  report?: NoiseReading[],
  kernel: Kernel = javascriptKernel(),
  firstChannel = 0,
) {
  const length = planes[0].length;
  const channels = planes.map((x, c) => {
    // A learned mono print can survive a later mono-to-stereo edit.
    const profile = opt.profile?.power[firstChannel + c] ?? opt.profile?.power[0] ?? noiseProfile(x, undefined, kernel);
    return suppressor(profile, opt, rate, !!report, kernel);
  });
  const out = planes.map((x) => x.slice());
  const link =
    channels.length === 2 && opt.smoothing > 0 ? stereoLink(channels[0], channels[1], opt.smoothing / 100) : null;
  let frames = 0;
  for (let center = -H; center < length + B; center += batchSize * H) {
    const count = Math.min(batchSize, Math.ceil((length + B - center) / H));
    channels.forEach((c, i) => c.batch.read(planes[i], center, count));
    for (let j = 0; j < count; j++) {
      const p = center + j * H;
      const record = p >= 0 && p < length;
      for (const c of channels) c.measure(j, p < 0);
      if (link) link(j, p > H * 2);
      for (const c of channels) c.apply(j, record);
      if (record) frames++;
    }
    channels.forEach((c, i) => c.batch.add(out[i], center, count));
    progress(Math.min(1, (center + count * H) / Math.max(1, length)));
  }
  if (report)
    for (const { reading } of channels) {
      for (let k = 0; k <= B; k++) reading.remaining[k] *= reading.profile[k] / Math.max(1, frames);
      report.push(reading);
    }
  return out;
}

export function denoise(
  x: Float32Array,
  opt: Denoise,
  progress: Progress,
  channel = 0,
  rate = 48000,
  report?: NoiseReading[],
  kernel?: Kernel,
) {
  return denoiseChannels([x], opt, progress, rate, report, kernel, channel)[0];
}
