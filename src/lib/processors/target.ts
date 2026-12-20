import type { Measurements } from './measurements';
import { gainSegment } from './gainCurve';
import { Loudness, IntegratedGate } from '../metering/loudness';
import { inspect, scalarDetector, type Detector } from './trueCeiling';

export type Target = { kind: 'loudness'; lufs: number; ceiling: number };
export const defaultTarget: Target = { kind: 'loudness', lufs: -14, ceiling: -1 };
export type Levels = { lufs: number; peak: number };
export type TargetReport = {
  before: Levels;
  after: Levels;
  change: number;
  reduction: number;
  trials: number;
};
type Profile = ReturnType<typeof survey>;
const linear = (db: number) => 10 ** (db / 20);
const db = (peak: number) => 20 * Math.log10(peak);

function integrated(planes: Float32Array[], rate: number, profile?: { step: number; energy: Float64Array }) {
  const meter = new Loudness(rate, 'offline');
  meter.push(planes[0], planes[1], false, 0, 0, profile);
  return meter.snapshot(false).integrated;
}

// Only source measurements live across previews. Lowering verifiedAt
// can add peak information. It never invalidates an earlier maximum.
function survey(planes: Float32Array[], rate: number) {
  const step = Math.max(1, Math.round(rate / 8000)) * 16;
  const count = Math.ceil(planes[0].length / step);
  const profile = { step, energy: new Float64Array(count), peaks: new Float32Array(count) };
  return { ...profile, lufs: integrated(planes, rate, profile), top: 0, verifiedAt: Infinity };
}

// Use the same reconstruction bank as Normalize and Clipper, including the
// file edges. Fold 16-sample maxima into a common envelope for all channels.
function linkedPeak(
  planes: Float32Array[],
  detector: Detector,
  profile?: Profile,
  threshold = Infinity,
  progress?: (n: number) => void,
) {
  if (profile && profile.verifiedAt <= threshold) return db(profile.top);
  const bins = new Float32Array(Math.ceil(planes[0].length / 16));
  let top = profile?.top ?? 0;
  for (const [c, x] of planes.entries()) {
    top = inspect(x, detector, bins, threshold, (n) => progress?.((c + n) / planes.length), undefined, top, profile);
  }
  if (profile) {
    profile.verifiedAt = threshold;
    profile.top = top;
  }
  return db(top);
}

export function measure(
  planes: Float32Array[],
  rate: number,
  detector = scalarDetector(),
  progress?: (n: number) => void,
): Levels {
  return { lufs: integrated(planes, rate), peak: linkedPeak(planes, detector, undefined, Infinity, progress) };
}

// Search on compact K-weighted energies. Split partial bins at the exact
// 100 ms hop, including at 44.1 kHz. Re-measure the actual PCM at the end.
function estimate(profile: Profile, curve: Float64Array, rate: number, length: number) {
  const gate = new IntegratedGate();
  const { energy, step } = profile;
  const hop = Math.round(rate / 10);
  let next = 0,
    carry = 0;
  const last = [0, 0, 0, 0];
  for (let i = 1; i * hop <= length; i++) {
    const end = (i * hop) / step;
    let sum = carry;
    carry = 0;
    for (; next < end; next++) {
      const a = curve[next],
        b = curve[next + 1];
      const power = (energy[next] * (a * a + a * b + b * b)) / 3;
      sum += power;
      if (next + 1 > end) carry = power * (next + 1 - end);
    }
    last[i % 4] = sum - carry;
    if (i >= 4) gate.add((last[0] + last[1] + last[2] + last[3]) / (4 * hop));
  }
  return gate.integrated;
}

// Times in milliseconds to change gain by 12 dB, and the time to ease
// into a peak on either side. Try slower recoveries first. All channels
// use the same maximum gain and the same automation, including attacks.
type Timing = readonly [attack: number, release: number, ease: number];
const timings: Timing[] = [
  [36, 84, 6],
  [21, 40, 4],
  [12, 22, 3],
  [8, 12, 2],
  [6, 8, 2],
];
const maxDrive = 18;
const knee = 0.09;
const kneeDb = db(1 + knee);
const trimDb = 0.2;

// Precompute the gain ceiling for one timing, independently of drive.
// The maximum at each control point is bounded by BOTH adjacent bins.
// A quadratic in dB eases the slope to zero around a peak. Propagate
// the outer, constant dB/ms part in two linear passes.
function headroom(limits: Float64Array, curve: Float64Array, ms: number, timing: Timing, speed = 1) {
  const [attackMs, releaseMs, ease] = timing;
  const width = Math.max(1, Math.round(ease / ms));
  const attack = linear((12 * ms * speed) / attackMs),
    release = linear((12 * ms * speed) / releaseMs);
  const down = Float64Array.from({ length: width + 1 }, (_, j) => attack ** ((j * j) / (2 * width)));
  const up = Float64Array.from({ length: width + 1 }, (_, j) => release ** ((j * j) / (2 * width)));
  for (let i = 0; i < curve.length; i++) {
    let max = Infinity;
    for (let j = i; j < Math.min(limits.length, i + width + 1); j++) max = Math.min(max, limits[j] * down[j - i]);
    for (let j = i - 1; j >= Math.max(0, i - 1 - width); j--) max = Math.min(max, limits[j] * up[i - 1 - j]);
    curve[i] = max;
  }
  for (let i = curve.length - 2; i >= 0; i--) curve[i] = Math.min(curve[i], curve[i + 1] * attack);
  for (let i = 1; i < curve.length; i++) curve[i] = Math.min(curve[i], curve[i - 1] * release);
}

// Round the knee and any sharp local maxima from intersecting ramps.
// Both operations can only decrease the allowed gain.
function envelope(maximum: Float64Array, drive: number, curve: Float64Array) {
  const gain = linear(drive),
    band = gain * knee,
    low = gain - band;
  for (let i = 0; i < curve.length; i++) {
    const x = maximum[i],
      d = x - low;
    curve[i] = d < 0 ? x : d > 2 * band ? gain : x - (d * d) / (4 * band);
  }
  let previous = curve[0];
  for (let i = 1; i < curve.length - 1; i++) {
    const v = curve[i];
    curve[i] = Math.min(v, (previous + curve[i + 1] + 2 * v) * 0.25);
    previous = v;
  }
}

function solve(
  profile: Profile,
  curve: Float64Array,
  rate: number,
  length: number,
  ceiling: number,
  desired: number,
  target: number,
  threshold: number,
) {
  const { step, peaks } = profile;
  // Ignore all bins outside this search budget, even if a previous
  // slider position verified more. Warm and cold searches must agree.
  const limits = Float64Array.from(peaks, (v) => (v >= threshold ? ceiling / v : Infinity));
  const candidate = new Float64Array(curve.length),
    maximum = new Float64Array(curve.length);
  let change = desired,
    trials = 0,
    score = Infinity,
    predicted = -Infinity,
    chosen = timings[0];
  for (const timing of timings) {
    // Favour slow changes and less extra gain, especially past +9 dB.
    // Score every trial since a change in the LUFS gate can cause jumps.
    const penalty = 0.11 / timing[0] + 0.65 / timing[1];
    if (penalty >= score) break;
    headroom(limits, maximum, (1000 * step) / rate, timing);
    let low = desired,
      high = desired + maxDrive;
    let bracketed = false,
      lowError = -1,
      highError = 1;
    for (let j = 0; j < 16; j++) {
      if (penalty + 0.023 * (low - desired) >= score) break;
      // Bracket in 3 dB steps. A safeguarded secant step then contracts
      // even an almost flat response close to the peak limit.
      const fraction = Math.max(0.18, Math.min(0.82, -lowError / (highError - lowError)));
      const input = j === 0 ? low : bracketed ? low + fraction * (high - low) : Math.min(low + 3, high);
      envelope(maximum, input, candidate);
      const error = estimate(profile, candidate, rate, length) - target;
      const drive = input - desired;
      const cost = Math.max(0, Math.abs(error) - 0.002) + 0.023 * drive + penalty + 0.004 * Math.max(0, drive - 9) ** 2;
      if (cost < score) {
        score = cost;
        chosen = timing;
        predicted = target + error;
        curve.set(candidate);
        change = input;
      }
      trials++;
      if (Math.abs(error) < 0.0025 || (j === 0 && error > 0)) break;
      if (error < 0) {
        low = input;
        lowError = error;
        if (low === high) break;
      } else {
        high = input;
        highError = error;
        bracketed = true;
      }
    }
  }
  if (!Number.isFinite(score)) throw Error('Could not find a safe loudness adjustment.');
  return { change, trials, chosen, limits, predicted };
}

function applyEnvelope(planes: Float32Array[], step: number, curve: Float64Array, previous?: Float64Array) {
  // A monotone cubic has no corners at control points and cannot exceed
  // the stricter endpoint cap. Only compute the shared ramp once.
  const gains = new Float64Array(step);
  for (let i = 0; i < curve.length - 1; i++) {
    const start = i * step,
      n = Math.min(step, planes[0].length - start);
    let { begin, first, second, third } = gainSegment(curve, i, step);
    const from = previous && gainSegment(previous, i, step);
    if (from && begin === from.begin && first === from.first && second === from.second && third === from.third)
      continue;
    for (let j = 0; j < n; j++) {
      gains[j] = begin;
      begin += first;
      first += second;
      second += third;
    }
    if (from) {
      for (let j = 0; j < n; j++) {
        gains[j] /= from.begin;
        from.begin += from.first;
        from.first += from.second;
        from.second += from.third;
      }
    }
    for (const x of planes) for (let j = 0; j < n; j++) x[start + j] *= gains[j];
  }
}

export function reachTarget(
  planes: Float32Array[],
  rate: number,
  target: Target,
  progress: (value: number) => void = () => {},
  detector = scalarDetector(),
  cache?: Measurements,
): TargetReport {
  const length = planes[0].length;
  const profile = cache ? cache.read(0, survey, planes, rate) : survey(planes, rate);
  const { lufs, step } = profile;
  const count = profile.peaks.length;
  if (!Number.isFinite(lufs))
    throw Error('No integrated LUFS reading. Use at least 400 ms of audio above the loudness gate.');
  progress(0.06);
  const desired = target.lufs - lufs;
  const safe = target.ceiling - 0.01;
  const ceiling = linear(safe);
  // A knee can act just below the threshold. Reserve that range and
  // the possible final trim in both the initial and the expanded scan.
  const margin = kneeDb + trimDb;
  const budget = desired + 2.3;
  const first = ceiling / linear(budget + margin);
  const peak = linkedPeak(planes, detector, profile, first, (n) => progress(0.06 + n * 0.28));
  const before = { lufs, peak };
  let change = desired,
    reduction = 0,
    trials = 1,
    actual: number;
  if (desired + peak > safe) {
    const curve = new Float64Array(count + 1);
    let best = solve(profile, curve, rate, length, ceiling, desired, target.lufs, first);
    trials += best.trials;
    if (best.change > budget) {
      const full = ceiling / linear(desired + maxDrive + margin);
      linkedPeak(planes, detector, profile, full, (n) => progress(0.34 + n * 0.21));
      best = solve(profile, curve, rate, length, ceiling, desired, target.lufs, full);
      trials += best.trials;
    }
    change = best.change;
    applyEnvelope(planes, step, curve);
    actual = integrated(planes, rate);
    // K weighting doesn't commute with changing gain. If the compact
    // estimate was close but the PCM measures low, interpolate towards a
    // slightly faster recovery. Never chase an unreachable target through
    // quiet passages. Verify the actual result under both constraints.
    const gap = target.lufs - actual;
    if (gap > 0.012 && gap < 0.24 && change > desired + 0.1 && best.predicted > target.lufs - 0.2) {
      const raised = new Float64Array(count + 1);
      const extra = Math.min(trimDb, desired + maxDrive - change);
      headroom(best.limits, raised, (1000 * step) / rate, best.chosen, 1.1);
      envelope(raised, change + extra, raised);
      const available = estimate(profile, raised, rate, length) - best.predicted;
      trials++;
      if (available >= 0.004) {
        const amount = Math.min(1, gap / available);
        for (let i = 0; i <= count; i++) raised[i] = curve[i] + amount * (raised[i] - curve[i]);
        applyEnvelope(planes, step, raised, curve);
        curve.set(raised);
        change += db(1 + amount * (linear(extra) - 1));
        actual = integrated(planes, rate);
      }
    }
    let min = Infinity;
    for (const v of curve) min = Math.min(min, v);
    reduction = Math.max(0, change - db(min));
  } else {
    const gain = linear(desired);
    for (const x of planes) for (let j = 0; j < length; j++) x[j] *= gain;
    actual = integrated(planes, rate);
  }
  progress(0.58);
  let after = {
    lufs: actual,
    peak: linkedPeak(planes, detector, undefined, Infinity, (n) => progress(0.58 + n * 0.31)),
  };
  // Correct residual error with static gain. The ceiling takes priority.
  for (let i = 0; i < 2; i++) {
    const correction = Math.min(safe - after.peak, target.lufs - after.lufs);
    if (!Number.isFinite(correction) || (Math.abs(correction) < 0.009 && after.peak <= target.ceiling)) break;
    const scale = linear(correction);
    for (const data of planes) for (let j = 0; j < length; j++) data[j] *= scale;
    change += correction;
    progress(0.9 + i * 0.05);
    after = measure(planes, rate, detector);
  }
  if (!Number.isFinite(after.lufs) || !(after.peak <= target.ceiling))
    throw Error('Could not verify a safe result. Try a lower target.');
  return { before, after, change, reduction, trials };
}
