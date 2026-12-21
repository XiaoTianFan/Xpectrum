import type { Streaming } from './stream';
import { measure, type Levels } from '../processors/target';
import type { Detector } from '../processors/trueCeiling';

export type PlaybackReport = { after: Levels; gain: number; reduction: number };
// Services measure a master for metadata, then play the decoded samples
// with that gain. A quiet track may have insufficient peak headroom.
export function playbackGain(before: Levels, v: Streaming) {
  if (v.policy === 'off' || !Number.isFinite(before.lufs)) return 0;
  const request = v.target - before.lufs;
  if (request <= 0 || v.policy === 'limit') return request;
  if (v.policy === 'down') return 0;
  return Math.max(0, Math.min(request, v.ceiling - before.peak));
}

// A linked, offline look-ahead limiter. Approach the largest imminent
// reduction with a linear attack. Follow with an exponential release,
// enforcing a strict upper bound even at file edges.
// A short circular buffer holds the future extrema, never a track copy.
export function limitPlayback(planes: Float32Array[], rate: number, ceiling: number, drive: number) {
  const [l, r] = planes;
  const look = Math.max(1, Math.round(rate * 0.005)),
    release = Math.exp(-1 / (rate * 0.1));
  const threshold = 10 ** (ceiling / 20);
  const queue = new Float64Array(look + 1);
  let st = 0,
    len = 0;
  let max = 0,
    hold = 0;
  // Each required gain reduction ramps in linearly over the last 5 ms
  // before its peak. Track a smoothed moving maximum in reduction units.
  const gains = new Float64Array(look + 1);
  for (let j = 0; j < l.length + look; j++) {
    const peak = j < l.length ? Math.max(Math.abs(l[j]), r ? Math.abs(r[j]) : 0) * drive : 0;
    const need = peak > threshold ? 1 - threshold / peak : 0;
    const idx = j % gains.length;
    gains[idx] = need;
    max = Math.max(max, need);
    while (len && queue[st] < j - look) {
      st = (st + 1) % queue.length;
      len--;
    }
    while (len && gains[queue[(st + len - 1) % queue.length] % gains.length] < need) len--;
    queue[(st + len) % queue.length] = j;
    len++;
    const i = j - look;
    const largest = gains[queue[st] % gains.length];
    // Start approaching the next maximum at the lookahead boundary.
    const left = queue[st] - i;
    hold = largest >= hold ? hold + (largest - hold) / Math.max(1, left) : Math.max(largest, hold * release);
    if (i >= 0) {
      const gain = drive * (1 - Math.max(hold, gains[i % gains.length]));
      l[i] *= gain;
      if (r) r[i] *= gain;
    }
  }
  return -20 * Math.log10(Math.max(1e-12, 1 - max));
}

export function applyPlayback(
  planes: Float32Array[],
  rate: number,
  v: Streaming,
  before: Levels,
  detector: Detector,
  progress: (n: number) => void,
): PlaybackReport {
  const gain = playbackGain(before, v);
  const drive = 10 ** (gain / 20);
  let reduction = 0;
  if (v.policy === 'limit') reduction = limitPlayback(planes, rate, v.ceiling, drive);
  else if (gain !== 0) for (const plane of planes) for (let i = 0; i < plane.length; i++) plane[i] *= drive;
  return { gain, reduction, after: measure(planes, rate, detector, progress) };
}
