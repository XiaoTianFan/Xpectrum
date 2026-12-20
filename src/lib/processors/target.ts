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
type Profile = { energy: Float64Array; peaks: Float32Array; step: number };
const linear = (db: number) => 10 ** (db / 20);
const db = (peak: number) => 20 * Math.log10(peak);

function integrated(planes: Float32Array[], rate: number, profile?: Profile) {
  const meter = new Loudness(rate, 'offline');
  meter.push(planes[0], planes[1], false, 0, 0, profile);
  return meter.snapshot(false).integrated;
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
  const bins = new Float32Array(Math.ceil(planes[0].length / 16));
  let top = 0;
  for (const [c, x] of planes.entries()) {
    top = Math.max(
      top,
      inspect(x, detector, bins, threshold, (n) => progress?.((c + n) / planes.length)),
    );
    if (!profile) continue;
    const stride = profile.step / 16;
    for (let i = 0; i < bins.length; i++) {
      const j = Math.floor(i / stride);
      profile.peaks[j] = Math.max(profile.peaks[j], bins[i]);
    }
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

// Work backwards to open headroom before each transient, then recover
// forward in time. Both ends of each interval obey the stricter of the
// adjacent limits. Apply the same sample-interpolated gain to both channels.
function envelope(limits: Float64Array, db: number, attack: number, release: number, curve: Float64Array) {
  const gain = linear(db);
  curve[limits.length] = Math.min(gain, limits[limits.length - 1]);
  for (let i = limits.length - 1; i >= 0; i--) {
    curve[i] = Math.min(gain, limits[i], i ? limits[i - 1] : Infinity, curve[i + 1] * attack);
  }
  for (let i = 1; i < curve.length; i++) curve[i] = Math.min(curve[i], curve[i - 1] * release);
}

function solve(
  profile: Profile,
  curve: Float64Array,
  rate: number,
  length: number,
  ceiling: number,
  desired: number,
  target: number,
) {
  let change = desired,
    trials = 0,
    score = Infinity;
  const { step, peaks } = profile;
  const limits = Float64Array.from(peaks, (v) => (v ? ceiling / v : Infinity));
  const candidate = new Float64Array(curve.length);
  // Prefer slow, transparent recovery and the least drive. Tighten only
  // when needed. Bound compensation to avoid turning room tone into music.
  for (const [attackMs, releaseMs] of [
    [10, 240],
    [6, 110],
    [3, 45],
  ]) {
    const attack = linear((12 * step * 1000) / (rate * attackMs));
    const release = linear((12 * step * 1000) / (rate * releaseMs));
    let low = desired,
      high = desired + 18;
    for (let j = 0; j < 12; j++) {
      const input = j === 0 ? low : (low + high) / 2;
      envelope(limits, input, attack, release, candidate);
      const error = estimate(profile, candidate, rate, length) - target;
      const cost = Math.abs(error) + 0.003 * (input - desired) + 0.0001 * (240 - releaseMs);
      if (cost < score) {
        score = cost;
        curve.set(candidate);
        change = input;
      }
      trials++;
      if (Math.abs(error) < 0.009 || (j === 0 && error > 0)) break;
      if (error < 0) low = input;
      else high = input;
    }
    if (score < 0.015) break;
  }
  if (!Number.isFinite(score)) throw Error('Could not find a safe loudness adjustment.');
  return { change, trials };
}

export function reachTarget(
  planes: Float32Array[],
  rate: number,
  target: Target,
  progress: (value: number) => void = () => {},
  detector = scalarDetector(),
): TargetReport {
  const length = planes[0].length;
  const step = Math.max(1, Math.round(rate / 8000)) * 16;
  const count = Math.ceil(length / step);
  const profile = { step, energy: new Float64Array(count), peaks: new Float32Array(count) };
  const lufs = integrated(planes, rate, profile);
  if (!Number.isFinite(lufs))
    throw Error('No integrated LUFS reading. Use at least 400 ms of audio above the loudness gate.');
  progress(0.06);
  const desired = target.lufs - lufs;
  const safe = target.ceiling - 0.01;
  const ceiling = linear(safe);
  // Skip only bins provably below the ceiling for the assumed drive. If
  // the optimizer needs more gain, extend the scan BEFORE touching PCM.
  const budget = desired + 1.5;
  const peak = linkedPeak(planes, detector, profile, ceiling / linear(budget), (n) => progress(0.06 + n * 0.28));
  const before = { lufs, peak };
  const curve = new Float64Array(count + 1);
  let change = desired,
    reduction = 0,
    trials = 1;
  if (desired + peak > safe) {
    let best = solve(profile, curve, rate, length, ceiling, desired, target.lufs);
    trials += best.trials;
    if (best.change > budget) {
      linkedPeak(planes, detector, profile, ceiling / linear(desired + 18), (n) => progress(0.34 + n * 0.21));
      best = solve(profile, curve, rate, length, ceiling, desired, target.lufs);
      trials += best.trials;
    }
    change = best.change;
    let min = Infinity;
    for (const v of curve) min = Math.min(min, v);
    reduction = Math.max(0, change - db(min));
  } else curve.fill(linear(desired));

  for (let i = 0; i < count; i++) {
    const start = i * step,
      end = Math.min(length, start + step);
    const gain = curve[i],
      slope = (curve[i + 1] - gain) / step;
    for (const data of planes) {
      for (let j = start; j < end; j++) data[j] *= gain + (j - start) * slope;
    }
  }
  progress(0.58);
  let after = measure(planes, rate, detector, (n) => progress(0.58 + n * 0.31));
  // K weighting doesn't commute with gain changes. Correct residual error
  // on the rendered signal, always giving the true peak ceiling priority.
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
