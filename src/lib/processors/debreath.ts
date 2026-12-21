import type { Kernel } from '../dsp/kernel';
import { breathScores, breathStep } from './breathDetector';
import type { Trace } from './dynamics';
import type { Measurements } from './measurements';
import type { Mark } from './changes';
import type { Progress } from './repair';

export type Debreath = {
  kind: 'debreath';
  sensitivity: number;
  mode: 'attenuate' | 'gate';
  reduction: number;
  fade: number;
};
type Scan = ReturnType<typeof breathScores>;

// A sharp percussion hit followed by a long, almost straight decay in dB
// can resemble an inhale. Test its fitted end-to-end fall and correlation.
function decay(db: Float32Array, start: number, end: number) {
  const n = end - start;
  let sum = 0,
    squares = 0,
    xy = 0;
  for (let i = start; i < end; i++) {
    const v = db[i];
    sum += v;
    squares += v * v;
    xy += (i - start - (n - 1) / 2) * v;
  }
  const xx = (n * (n * n - 1)) / 12;
  return xy * n < -16 * xx && xy * xy > 0.72 * xx * (squares - (sum * sum) / n);
}

export function breathRegions({ scores, level }: Scan, sensitivity: number) {
  const threshold = 2.55 + (50 - sensitivity) * 0.058;
  const minimum = Math.round((0.14 - sensitivity * 0.0009) / breathStep);
  const confidence = new Float32Array(scores.length);
  // Smooth over 32 ms, clipping extreme logits so a single outlier cannot
  // erase its neighbours. Never classify digital silence as a breath.
  for (let j = 0; j < scores.length; j++) {
    let sum = 0,
      weight = 0;
    for (let d = -4; d <= 4; d++) {
      if (j + d < 0 || j + d >= scores.length) continue;
      const w = 5 - Math.abs(d);
      sum += Math.min(6, Math.max(-6, scores[j + d])) * w;
      weight += w;
    }
    confidence[j] = level[j] < -110 ? -10 : sum / weight;
  }

  // A high-confidence core can extend into softer edges. Bridge very
  // short dips, then keep the fade inside the accepted interval.
  const regions: { start: number; end: number }[] = [];
  const low = threshold - 1.25;
  for (let start = 0; start < scores.length; ) {
    if (confidence[start] < low) {
      start++;
      continue;
    }
    let end = start + 1,
      peak = confidence[start];
    for (let i = end; i < scores.length && i < end + 3; i++) {
      if (confidence[i] >= low) {
        end = i + 1;
        peak = Math.max(peak, confidence[i]);
      }
    }
    if (peak >= threshold && end - start >= minimum && (end - start) * breathStep <= 1.8 && !decay(level, start, end)) {
      regions.push({ start, end });
    }
    start = end;
  }
  return regions;
}

export function debreath(
  planes: Float32Array[],
  rate: number,
  opt: Debreath,
  progress?: Progress,
  kernel?: Kernel,
  mark?: Mark,
  cache?: Measurements,
) {
  const scan = cache
    ? cache.read(0, breathScores, { planes, kernel, progress }, rate)
    : breathScores({ planes, kernel, progress }, rate);
  const regions = breathRegions(scan, opt.sensitivity);
  const step = breathStep * rate;
  const mute = opt.mode === 'gate';
  const gain = mute ? 0 : 10 ** (-opt.reduction / 20);
  const depth = mute ? 60 : opt.reduction;
  const trace: Trace = { step, scale: 24, values: new Float32Array(scan.scores.length) };
  const length = planes[0].length;
  let samples = 0;
  for (const region of regions) {
    const start = Math.max(0, Math.round((region.start - 0.5) * step));
    const end = Math.min(length, Math.round((region.end - 0.5) * step));
    const fade = Math.max(1, Math.min(Math.round((rate * opt.fade) / 1000), Math.floor((end - start) * 0.4)));
    if (gain === 1 || end <= start) continue;
    samples += end - start;
    mark?.(start, end);
    trace.values.fill(depth, region.start, region.end);
    for (const x of planes) {
      for (let j = 0; j < fade; j++) {
        const t = j / fade;
        const scale = 1 + (gain - 1) * t * t * (3 - 2 * t);
        x[start + j] *= scale;
        x[end - j - 1] *= scale;
      }
      if (mute) x.fill(0, start + fade, end - fade);
      else for (let j = start + fade; j < end - fade; j++) x[j] *= gain;
    }
  }
  progress?.(1);
  const note = regions.length
    ? `${regions.length} ${regions.length === 1 ? 'breath' : 'breaths'} · ${(samples / rate).toFixed(2)} s ${mute ? 'gated' : 'attenuated'}`
    : 'No breaths detected. Try increasing sensitivity.';
  return { trace, note };
}
