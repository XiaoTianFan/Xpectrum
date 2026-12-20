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
function periodicity(x: Float32Array, rate: number, hop: number) {
  const width = Math.min(x.length, Math.round(0.13 * rate));
  const scale = rate > 6200 ? 4 : rate > 2200 ? 2 : 1;
  const n = Math.ceil(width / scale);
  const limit = Math.floor(Math.min(width >> 1, Math.ceil(rate / 20)) / scale);
  const prefix = new Float64Array(n + 1);
  const suffix = new Float64Array(n + 1);

  // Reuse whole hops common to overlapping windows. Never subtract a
  // departing loud sample from the energy of a near-silent interval.
  const span = hop / scale;
  const slots = Math.ceil(n / span);
  const times = new Int32Array(slots).fill(-1);
  const dots = new Float64Array(slots * (limit + 1));
  const bases = new Uint32Array(slots);
  let last = -1,
    result = 0;
  return (center: number) => {
    const start = Math.max(0, Math.min(center - (width >> 1), x.length - width));
    if (start === last) return result;
    for (let i = 0; i < n; i++) {
      prefix[i + 1] = prefix[i] + x[start + i * scale] ** 2;
      suffix[n - i - 1] = suffix[n - i] + x[start + (n - i - 1) * scale] ** 2;
    }
    for (let i = 0; i < slots; i++) {
      const at = start + i * hop;
      const slot = Math.floor(at / hop) % slots;
      const base = slot * (limit + 1);
      bases[i] = base;
      if (times[slot] === at) continue;
      times[slot] = at;
      // Compute up to the end of the signal, since later windows can
      // reuse this hop at larger lags. A final odd sample counts too.
      const max = Math.min(limit, Math.ceil((x.length - at - hop) / scale));
      for (let k = 1; k <= max; k++) {
        let dot = 0;
        for (let j = at; j < at + hop; j += scale) dot += x[j] * x[j + k * scale];
        dots[base + k] = dot;
      }
    }

    let best = 0,
      previous = 1,
      rising = false;
    for (let k = 1; k <= limit; k++) {
      const full = Math.floor((n - k) / span);
      let dot = 0;
      for (let i = 0; i < full; i++) dot += dots[bases[i] + k];
      for (let j = full * span; j < n - k; j++) dot += x[start + j * scale] * x[start + (j + k) * scale];
      const r = dot / (Math.sqrt(prefix[n - k] * suffix[k]) + 1e-18);
      if (r > previous) rising = true;
      if (rising && r > best) best = r;
      previous = r;
    }
    last = start;
    result = best;
    return best;
  };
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
  // Maintain roughly 100 ms of context and distinguish subsonic pressure
  // from a musical bass note even at the highest crossover.
  const sampleRate = rate / stride;
  const size = sampleRate > 6650 ? 1024 : sampleRate > 3350 ? 512 : 256;
  const hop = size / 8;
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
  const preservation = unit(protect / 0.85);
  let maxCut = 0;
  for (const [c, { low, upper, sr }] of channels.entries()) {
    const other = channels[1 - c]?.low;
    const values = c ? trace.right : trace.values;
    const transform = lowTransform(low, size, hop);
    const width = Math.min(size / 2, Math.ceil((1.65 * limit * size) / sr));
    const mask = new Float64Array(width);
    const partials = stablePartials(width);
    const periodicityAt = periodicity(low, sr, hop);
    const smooth = new Float64Array(width + 2);
    let confidence = 0,
      coverage = 0;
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
    const bands = Math.min(highBin, Math.round((245 * size) / sr));
    const bass = Math.round((55 * size) / sr);
    const rolloff = Float64Array.from({ length: width }, (_, k) => ((k * sr) / (size * 33)) ** 4);
    for (let j = 0; j < frames; j++) {
      if (!(j % 128)) progress(0.24 + (0.76 * (c + (0.8 * j) / frames)) / channels.length);
      const center = j * hop;
      const power = transform.read(center);
      const stable = partials(j, transform);
      let sumAmp = 0,
        sumPower = 0,
        subAvg = 0,
        all = 0,
        tilt = 0;
      let sub = 0,
        lo = 0,
        total = 0,
        moment = 0,
        bottom = 0;
      for (let k = 0; k < width; k++) {
        smooth[k] += (power[k] - smooth[k]) * (j ? 0.35 : 1);
        if (k <= under) {
          sub += power[k];
          subAvg += smooth[k];
        }
        if (k <= range) {
          lo += power[k];
          tilt += smooth[k];
        }
        if (k <= bass) bottom += power[k];
        all += smooth[k];
        if (k < bands) {
          sumAmp += Math.sqrt(smooth[k]);
          sumPower += smooth[k];
        }
        total += power[k];
        moment += power[k] * power[k];
      }
      if (total < floor) {
        confidence = coverage = 0;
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
      const bed = Math.max(floor, average(j - 12, j - 7), average(j + 7, j + 12));
      const hit = unit((bottom / (total + 1e-12) - 0.7) / 0.22) * unit(Math.log10(total / bed) - 1.25);
      const rumbling = (sub + 0.7 * subAvg + 0.009 * lo + floor * 0.01) / (total + 0.7 * all + high * 0.12 + floor);
      // A narrow bass line can leak into bins up to 30 Hz. Check for
      // energy nearer DC and a diffuse spectrum before opening the
      // wider mask. The isolated thump detector can override both.
      const ultra = power[0] + power[1] + smooth[0] + smooth[1];
      const pressure = ultra / (total + all + high * 0.065 + floor);
      const air = unit((ultra / (sub + subAvg + floor) - 0.012) * 14);
      const broad = flat * unit((rumbling - 0.012) / 0.024);
      const cue = Math.max(
        hit,
        broad,
        unit((10 * Math.log10(rumbling) + 14 + (sensitivity - 0.55) * 14 + incoherence * 3) / 7),
      );
      const rumble = unit((10 * Math.log10((total + floor) / (high + floor)) + 13 + 15 * (sensitivity - 0.55)) / 10);
      const active = unit(Math.log10(total / floor)) * rumble;

      // The squared mean amplitude divided by the mean power approaches
      // one for a broad, uniform spectrum and zero for sparse notes.
      const uniformity = (sumAmp * sumAmp) / (sumPower * bands + floor);
      coverage = Math.max(coverage * 0.76, unit((uniformity - 0.735) / 0.115) * unit((pressure - 0.0015) / 0.007));
      const support = Math.max(hit, unit((pressure - 0.002) / 0.018) * air);
      const wide = active * Math.max(coverage, unit(cue * 1.13) * (1 - preservation * (1 - support)));
      confidence = Math.max((0.74 + 0.14 * flat) * confidence, wide);
      const narrow =
        air *
        unit((Math.log10(ultra / floor + 1e-10) - 0.35) / 1.6) *
        unit((10 * Math.log10(pressure + 1e-10) + 31 + 14 * (sensitivity - 0.55)) / 11);
      if (Math.max(confidence, narrow) < 0.015) continue;

      const periodic = periodicityAt(center);
      const tone = unit((periodic - 0.64) / 0.26) * preservation;
      const depth = opt.reduction * confidence * (1 - tone * (1 - hit));
      // A pitched signal can coexist with much lower wind. Require
      // stronger periodicity to exempt the sub band. Use the full tone
      // guard near padded edges where spectral leakage is unavoidable.
      const subTone =
        center <= size || center + size >= low.length ? tone : unit((periodic - 0.963) * 35) * preservation;
      const subDepth = opt.reduction * narrow * (1 - subTone);
      if (Math.max(subDepth, depth) < 0.03) continue;
      const wideGain = 1 - 10 ** (-depth / 20);
      const subGain = 1 - 10 ** (-subDepth / 20);

      const base = (lo + 0.4 * tilt + 0.4 * sub) / (1.4 * (range + 1));
      const core = Math.min((sub + 0.7 * subAvg + floor) / (1.7 * (under + 0.5)), (ultra + floor) / 1.5);
      const turbulent = unit((flat - 0.7) / 0.3) * unit((total / (high + floor) - 1.3) / 2.6);
      const weight = unit((pressure - 0.045) / 0.12);
      const broadband =
        (((0.1 + 3.0 * turbulent) * total) / highBin) *
        coverage *
        Math.max(unit((0.31 - periodic) * 10), unit((pressure - 0.006) / 0.018));
      // Bound the estimated wind power as we move up the spectrum.
      // Each neighborhood can lower the bound. A strong note above a
      // quiet band cannot drive it back up. Broad gusts can still pass.
      const slope = 0.79 + 0.18 * flat + 0.042 * weight;
      const allowance = 0.85 + 1.3 * flat + weight * 3.6;
      let rolling = core;
      let changed = 0;
      for (let k = 0; k < width; k++) {
        const f = (k * sr) / size;
        const local = (power[k] + 0.65 * ((power[k - 1] ?? power[1]) + power[k + 1]) + 0.45 * smooth[k]) / 2.75;
        if (k > under) {
          const near = (smooth[k - 2] + smooth[k - 1] + smooth[k] + smooth[k + 1] + smooth[k + 2]) * 0.2;
          rolling = Math.min(rolling * slope, 3.0 * near);
        }
        const estimate = Math.max(rolling * allowance, broadband);
        const prominent = unit((local - 1.8 * base) / (2.2 * base + floor)) * unit((f - 25) / 27) * (1 - 0.5 * flat);
        const ridge = unit((local - estimate) / (local + floor)) * unit((f - 7) / 19);
        const stableLine = stable[k] * (1 - 0.5 * flat);
        const amount =
          wideGain * (1 - (1 - hit) * Math.max(preservation * ridge, protect * prominent, protect * stableLine));
        const lower = subGain / (1 + rolloff[k] * (0.02 + (0.125 * local) / (core + floor)));
        mask[k] = Math.max(amount, lower * (1 - protect * stable[k] * unit((f - 9) / 11)));
        changed += power[k] * mask[k];
      }
      if (changed < 1e-12) continue;
      values[j] = Math.max(depth, subDepth);
      maxCut = Math.max(maxCut, depth, subDepth);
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
