import { Loudness, LoudnessGate } from '../metering/loudness';
import { TruePeak } from '../metering/truePeak';

export type Target = { kind: 'loudness'; lufs: number; ceiling: number };
export const defaultTarget: Target = { kind: 'loudness', lufs: -14, ceiling: -1 };
export type Levels = { lufs: number; peak: number };
export type TargetReport = {
  before: Levels; after: Levels; change: number; reduction: number; trials: number;
};
type Profile = { energy: Float64Array; peaks: Float32Array; step: number };
const linear = (db: number) => 10 ** (db / 20);

export function measure(planes: Float32Array[], rate: number, profile?: Profile): Levels {
  const meter = new Loudness(rate);
  meter.push(planes[0], planes[1], false, 0, 0, profile);
  let peak = -Infinity;
  for (const data of planes) peak = Math.max(peak, new TruePeak().push(data, 0, true, 30, profile).hold);
  return { lufs: meter.snapshot(false).integrated, peak };
}

// Evaluate candidate gain automation against a compact K-weighted energy
// envelope. Keep 400 ms blocks, 100 ms strides and both integrated gates.
// Only the final candidate needs a second full PCM / true peak measurement.
function estimate(profile: Profile, curve: Float64Array, rate: number, length: number) {
  const gate = new LoudnessGate();
  const { energy, step } = profile;
  const hop = Math.round(rate / 10);
  let next = 0;
  const last = [0,0,0,0];
  for (let i = 1; i*hop <= length; i++) {
    const end = Math.round(i * hop / step);
    let sum = 0;
    for (; next < end; next++) {
      const amplitude = (curve[next] + curve[next+1]) / 2;
      sum += energy[next] * amplitude * amplitude;
    }
    last[i % 4] = sum;
    if (i >= 4) gate.add((last[0]+last[1]+last[2]+last[3]) / (4*hop));
  }
  return gate.integrated;
}

// Work backwards to open headroom before each transient, then recover
// forward in time. Both ends of each interval obey the stricter of the
// adjacent limits. Apply the same sample-interpolated gain to both channels.
function envelope(limits: Float64Array, db: number, attack: number, release: number, curve: Float64Array) {
  const gain = linear(db);
  curve[limits.length] = Math.min(gain, limits[limits.length-1]);
  for (let i = limits.length-1; i >= 0; i--) {
    curve[i] = Math.min(gain, limits[i], i ? limits[i-1] : Infinity, curve[i+1] * attack);
  }
  for (let i = 1; i < curve.length; i++) curve[i] = Math.min(curve[i], curve[i-1] * release);
}

export function reachTarget(planes: Float32Array[], rate: number, target: Target,
  progress: (value: number) => void = () => {}): TargetReport {
  const length = planes[0].length;
  const step = Math.max(1, Math.round(rate / 500));
  const count = Math.ceil(length / step);
  const profile = { step, energy: new Float64Array(count), peaks: new Float32Array(count) };
  const before = measure(planes, rate, profile);
  if (!Number.isFinite(before.lufs)) throw Error('No integrated LUFS reading. Use at least 400 ms of audio above the loudness gate.');
  progress(.28);
  const desired = target.lufs - before.lufs;
  const safe = target.ceiling - .01;
  const driven = desired + before.peak > safe;
  const curve = new Float64Array(count + 1);
  let change = desired, reduction = 0, trials = 1;
  if (driven) {
    const ceiling = linear(safe);
    const limits = Float64Array.from(profile.peaks, v => v ? ceiling / v : Infinity);
    const candidate = new Float64Array(count + 1);
    let score = Infinity;
    // Prefer slow, transparent recovery and the least drive. Tighten only
    // when needed. Bound compensation to avoid turning room tone into music.
    for (const [attackMs, releaseMs] of [[10,240],[6,110],[3,45]]) {
      const attack = linear(12 * step * 1000 / (rate * attackMs));
      const release = linear(12 * step * 1000 / (rate * releaseMs));
      let low = desired, high = desired + 18;
      for (let j = 0; j < 11; j++) {
        const input = j === 0 ? low : (low + high) / 2;
        envelope(limits, input, attack, release, candidate);
        const result = estimate(profile, candidate, rate, length);
        const error = result - target.lufs;
        const cost = Math.abs(error) + .003 * (input-desired) + .0001 * (240-releaseMs);
        if (cost < score) {
          score = cost;
          curve.set(candidate);
          change = input;
        }
        trials++;
        if (Math.abs(error) < .015 || (j === 0 && error > 0)) break;
        if (error < 0) low = input;
        else high = input;
      }
      progress(.28 + .30 * trials / 34);
      if (score < .02) break;
    }
    if (!Number.isFinite(score)) throw Error('Could not find a safe loudness adjustment.');
    let min = Infinity;
    for (const v of curve) min = Math.min(min, v);
    reduction = Math.max(0, change - 20*Math.log10(min));
  } else curve.fill(linear(desired));

  for (let i = 0; i < count; i++) {
    const start = i*step, end = Math.min(length, start + step);
    const gain = curve[i], slope = (curve[i+1] - gain) / step;
    for (const data of planes) {
      for (let j = start; j < end; j++) data[j] *= gain + (j-start)*slope;
    }
  }
  progress(.62);
  let after = measure(planes, rate);
  // K weighting doesn't commute with gain changes. Correct residual error
  // on the rendered signal, always giving the true peak ceiling priority.
  for (let i = 0; i < 2; i++) {
    const correction = Math.min(safe - after.peak, target.lufs - after.lufs);
    if (!Number.isFinite(correction) || (Math.abs(correction) < .009 && after.peak <= target.ceiling)) break;
    const scale = linear(correction);
    for (const data of planes) for (let j = 0; j < length; j++) data[j] *= scale;
    change += correction;
    progress(.8 + i * .08);
    after = measure(planes, rate);
  }
  if (!Number.isFinite(after.lufs) || !(after.peak <= target.ceiling)) throw Error('Could not verify a safe result. Try a lower target.');
  return { before, after, change, reduction, trials };
}
