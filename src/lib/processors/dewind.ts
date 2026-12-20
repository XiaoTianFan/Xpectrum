import type { Measurements } from './measurements';
import type { Mark } from './changes';
import type { Trace } from './dynamics';
import type { Progress } from './repair';
import { lowBand, lowStride, lowTransform, subtract } from './lowBand';

export type Dewind = { kind: 'dewind'; reduction: number; frequency: number; sensitivity: number; protection: number };
export const defaultDewind: Dewind = { kind: 'dewind', reduction: 18, frequency: 280, sensitivity: 55, protection: 85 };
const unit = (v: number) => Math.max(0, Math.min(1, v));

// Highest normalized autocorrelation over plausible bass/voice periods.
// The detector runs on a low-passed, decimated copy only. Look for a real
// secondary peak, not the high correlation of adjacent samples in rumble.
function periodicity(x: Float32Array, center: number, rate: number) {
  const width = Math.round(0.13 * rate);
  const start = Math.max(0, Math.min(center - (width >> 1), x.length - width)),
    end = Math.min(x.length, start + width);
  const scale = rate > 2200 ? 2 : 1;
  const limit = Math.min((end - start) >> 1, Math.ceil(rate / 20));
  let best = 0,
    previous = 1,
    rising = false;
  for (let lag = scale; lag <= limit; lag += scale) {
    let aa = 0,
      bb = 0,
      ab = 0;
    for (let j = start + lag; j < end; j += scale) {
      const a = x[j],
        b = x[j - lag];
      aa += a * a;
      bb += b * b;
      ab += a * b;
    }
    const r = ab / (Math.sqrt(aa * bb) + 1e-18);
    if (r > previous) rising = true;
    if (rising && r > best) best = r;
    previous = r;
  }
  return best;
}

// Phase coherence after half a window separates steady lines from
// stochastic wind energy, even when both overlap in the low spectrum.
function stablePartials(width: number) {
  const past = Array.from({ length: 4 }, () => ({ r: new Float32Array(width), i: new Float32Array(width) }));
  const rr = new Float64Array(width),
    ii = new Float64Array(width),
    before = new Float64Array(width),
    after = new Float64Array(width),
    stable = new Float64Array(width);
  return (frame: number, z: ReturnType<typeof lowTransform>) => {
    const history = past[frame % 4];
    for (let k = 1; k < width; k++) {
      const x = history.r[k],
        y = history.i[k],
        a = z.r[k],
        b = z.i[k];
      const prior = x * x + y * y;
      before[k] = 0.92 * before[k] + prior;
      after[k] = 0.92 * after[k] + a * a + b * b;
      rr[k] = 0.92 * rr[k] + x * a + y * b;
      ii[k] = 0.92 * ii[k] + y * a - x * b;
      const agreement = (rr[k] * rr[k] + ii[k] * ii[k]) / (before[k] * after[k] + 1e-16);
      stable[k] = unit((agreement - 0.43) / 0.38);
      history.r[k] = a;
      history.i[k] = b;
    }
    return stable;
  };
}

const size = 256,
  hop = 32;
export function dewind(
  planes: Float32Array[],
  rate: number,
  opt: Dewind,
  progress: Progress,
  mark?: Mark,
  cache?: Measurements,
) {
  const limit = Math.min(rate * 0.43, opt.frequency);
  const stride = lowStride(rate, limit);
  const step = hop * stride,
    frames = Math.ceil(planes[0].length / step);
  const trace: Trace = {
    step,
    values: new Float32Array(frames),
    right: planes[1] && new Float32Array(frames),
    scale: Math.max(1, opt.reduction),
  };
  if (!opt.reduction || frames < 3) return { trace };
  const channels = planes.map((x, c) =>
    cache ? cache.read(c, lowBand, x, rate, limit, hop) : lowBand(x, rate, limit, hop),
  );
  progress(0.24);
  const sensitivity = opt.sensitivity / 100,
    protect = opt.protection / 100;
  const floor = 10 ** ((-38 - sensitivity * 38) / 10);
  let maxCut = 0;
  for (const [c, { low, upper, sr }] of channels.entries()) {
    const other = channels[1 - c]?.low;
    const values = c ? trace.right : trace.values;
    const transform = lowTransform(low, size, hop);
    const width = Math.min(size / 2, Math.ceil((1.65 * limit * size) / sr));
    const mask = new Float64Array(width);
    const partials = stablePartials(width);
    const smooth = new Float64Array(width);
    let confidence = 0;
    const under = Math.round((31 * size) / sr),
      range = Math.round((Math.min(limit * 0.72, 110) * size) / sr);
    const energy = new Float64Array(frames + 1);
    for (let j = 0; j < frames; j++) {
      let sum = 0;
      for (let k = j * hop; k < Math.min((j + 1) * hop, low.length); k++) sum += low[k] ** 2;
      energy[j + 1] = energy[j] + sum / hop;
    }
    const average = (a: number, b: number) => (a < 0 || b > frames ? Infinity : (energy[b] - energy[a]) / (b - a));
    const highBin = Math.min(width, Math.round((limit * size) / sr));
    for (let j = 0; j < frames; j++) {
      if (!(j % 128)) progress(0.24 + (0.76 * (c + (0.8 * j) / frames)) / channels.length);
      const center = j * hop;
      const power = transform.read(center);
      const stable = partials(j, transform);
      let sub = 0,
        lo = 0,
        total = 0,
        moment = 0,
        bottom = 0;
      for (let k = 0; k < width; k++) {
        smooth[k] += (power[k] - smooth[k]) * (j ? 0.35 : 1);
        if (k <= under) sub += power[k];
        if (k <= range) lo += power[k];
        if (k <= Math.round((55 * size) / sr)) bottom += power[k];
        total += power[k];
        moment += power[k] * power[k];
      }
      if (total < floor) {
        confidence = 0;
        continue;
      }
      const a = Math.max(0, center - 3 * hop),
        b = Math.min(low.length, center + 3 * hop);
      let left = 0,
        right = 0,
        cross = 0;
      if (other)
        for (let k = a; k < b; k++) {
          left += low[k] ** 2;
          right += other[k] ** 2;
          cross += low[k] * other[k];
        }
      const incoherence = other ? 1 - unit(Math.abs(cross) / Math.sqrt(left * right + 1e-18)) : 0;
      let high = 0;
      for (let k = Math.max(0, j - 2); k < Math.min(j + 2, frames); k++) high += upper[k] * 0.25;
      // A broad low spectrum suggests turbulence, even on a mic with
      // a built-in low cut. A shorter isolated sub-bass hit can also be wind.
      const flat = unit(((total * total) / (moment * highBin + 1e-20) - 0.18) / 0.165);
      let subAvg = 0,
        all = 0,
        tilt = 0;
      for (let k = 0; k < width; k++) {
        if (k <= under) subAvg += smooth[k];
        all += smooth[k];
        if (k <= range) tilt += smooth[k];
      }
      const bed = Math.max(floor, average(j - 12, j - 7), average(j + 7, j + 12));
      const hit = unit((bottom / (total + 1e-12) - 0.7) / 0.22) * unit(Math.log10(total / bed) - 1.25);
      const rumbling = (sub + 0.7 * subAvg + 0.009 * lo + floor * 0.01) / (total + 0.7 * all + high * 0.12 + floor);
      const prominence = 10 * Math.log10(rumbling);
      const ultra = power[0] + power[1] + smooth[0] + smooth[1];
      const continuous = unit(ultra / (0.3 * sub + 0.3 * subAvg + floor));
      const broadBandSupport = unit((rumbling - 0.016) / 0.03) * unit(0.22 + continuous);
      const broadband = flat * broadBandSupport;
      const turbulent = unit((flat - 0.7) / 0.3) * unit((total / (high + floor) - 1.3) / 2.6) * broadBandSupport;
      const cue = Math.max(
        hit,
        broadband,
        unit((prominence + 14 + (sensitivity - 0.55) * 14 + incoherence * 3) / 7) * (0.84 + 0.16 * continuous),
      );
      const rumble = unit((10 * Math.log10((total + floor) / (high + floor)) + 13 + 15 * (sensitivity - 0.55)) / 10);
      const active = unit(Math.log10(total / floor)) * rumble;
      confidence = Math.max((0.74 + 0.14 * flat) * confidence, unit(cue * 1.13) * active);
      if (confidence < 0.015) continue;
      const tone = unit((periodicity(low, center, sr) - 0.64) / 0.26);
      const evidence = confidence * (1 - unit((tone * protect) / 0.81) * (1 - hit));
      const depth = opt.reduction * evidence;
      if (depth < 0.03) continue;
      const base = (lo + 0.4 * tilt + 0.4 * sub) / (1.4 * (range + 1));
      const estimate = Math.max(base, (flat * total) / highBin);
      const noise = Math.min(
        estimate,
        ((sub + 0.7 * subAvg + floor) / (1.7 * (under + 0.5))) * 1.55 + estimate * (flat ** 2 * 0.75 + turbulent * 0.5),
      );
      const floorGain = 10 ** (-depth / 20);
      let changed = 0;
      for (let k = 0; k < width; k++) {
        const local = power[k] + 0.65 * ((power[k - 1] ?? power[1]) + power[k + 1]) + 0.45 * smooth[k];
        const f = (k * sr) / size;
        const weight = flat + (1 - flat) / (1 + (f / 193) ** 5);
        const snr = local / (2.6 * noise * weight + floor);
        const harmonic =
          Math.max(unit((snr - 1.8) / 2.4) * unit((f - 29) / 30) * (1 - flat * 0.44), stable[k] * (1 - flat * 0.48)) *
          (1 - hit);
        mask[k] = (1 - floorGain) * (1 - harmonic * protect);
        changed += power[k] * mask[k];
      }
      if (changed < 1e-12) continue;
      values[j] = depth;
      maxCut = Math.max(maxCut, depth);
      transform.add(center, mask);
    }
    if (values.some(Boolean)) subtract(planes[c], transform.residual, stride, mark);
    progress(0.24 + (0.76 * (c + 1)) / channels.length);
  }
  const note = maxCut
    ? 'Up to ' + maxCut.toFixed(1) + ' dB of wind reduction'
    : 'No wind detected at this sensitivity.';
  return { trace, note };
}
