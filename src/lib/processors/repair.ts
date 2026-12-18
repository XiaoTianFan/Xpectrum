import type { SelectionArea } from '../../store';
import { BINS as B, HOP_SIZE as H, WINDOW_SIZE as N, hann, normalization, OVERLAP } from '../dsp/kernel';
import { fillMask, melMap, editSpans } from '../dsp/mask';
import { fft, inverseFft } from '../fft';

export type Repair = { kind: 'repair'; direction: 'both' | 'time' | 'frequency'; strength: number };
export type Region = { selections: SelectionArea[]; inverted: boolean };
export type Progress = (n: number) => void;
export const spectrum = () => ({ r: new Float32Array(N), i: new Float32Array(N) });
type Spectrum = ReturnType<typeof spectrum>;
export function analyze(x: Float32Array, center: number, { r, i }: Spectrum) {
  for (let j = 0; j < N; j++) r[j] = (x[center - B + j] ?? 0) * hann[j];
  i.fill(0);
  fft(r, i);
}

// Add the spectral *difference* to an untouched dry copy. Away from edited
// windows, even the low bits of floating-point samples stay unchanged.
export function addDifference(y: Float32Array, center: number, { r, i }: Spectrum) {
  for (let k = 1; k < B; k++) {
    r[N - k] = r[k];
    i[N - k] = -i[k];
  }
  i[0] = i[B] = 0;
  inverseFft(r, i);
  const start = center - B;
  for (let j = Math.max(-start, 0); j < Math.min(N, y.length - start); j++) {
    y[start + j] += r[j] * hann[j] * normalization[OVERLAP * H + (j % H)];
  }
}

// Advance the phase from a pair of clean frames, preserving off-bin
// sinusoids. Fall back to the bin center if the second frame is unavailable.
function predict(frames: Spectrum[], k: number, anchor: number, delta: number, weight: number, out: Spectrum) {
  const a = frames[anchor],
    b = frames[anchor - Math.sign(delta)];
  const angle = Math.atan2(a.i[k], a.r[k]);
  const step = b ? angle - Math.atan2(b.i[k], b.r[k]) : (Math.sign(delta) * k * Math.PI) / 2;
  const phase = angle + Math.abs(delta) * step;
  const mag = Math.hypot(a.r[k], a.i[k]) * weight;
  out.r[k] += Math.cos(phase) * mag;
  out.i[k] += Math.sin(phase) * mag;
}

export function repair(x: Float32Array, rate: number, opt: Repair, region: Region, progress: Progress) {
  const { selections, inverted } = region;
  if (!selections.length) throw Error('Draw a region on the spectrogram first.');
  const count = Math.ceil(x.length / H);
  const spans = inverted ? [{ start: 0, end: count }] : editSpans(selections, count, 1);
  const y = x.slice(),
    diff = spectrum();
  const tile = 96,
    context = 80;
  const masks = new Uint8Array(B * (tile + 2 * context));
  const frames = Array.from({ length: tile + 2 * context }, spectrum);
  const rows = melMap(rate, B).rows;
  const previous = new Int32Array(B),
    next = new Int32Array(B);
  let changed = false;
  for (const span of spans) {
    // A long full-band dropout can span many tiles. Keep two clean edge
    // pairs for that entire gap so there is no dry hole in the middle.
    const boundaries: Spectrum[] = [];
    const pre = span.start - 3,
      post = span.end + 2;
    if (!inverted && selections.every((s) => s.type === 'time') && span.end - span.start > context - 6) {
      for (const at of [pre - 1, pre, post, post + 1]) {
        const frame = spectrum();
        if (at >= 0 && at < count) analyze(x, at * H, frame);
        boundaries.push(frame);
      }
    }
    for (let base = span.start; base < span.end; base += tile) {
      const start = Math.max(0, base - context),
        end = Math.min(count, base + tile + context);
      const total = end - start;
      fillMask(selections, start, total, count, rows, masks);
      if (inverted) for (let j = 0; j < total * B; j++) masks[j] = 255 - masks[j];
      for (let f = 0; f < total; f++) analyze(x, (start + f) * H, frames[f]);
      previous.fill(-1);
      next.fill(0);
      for (let f = base - start; f < Math.min(base + tile, span.end) - start; f++) {
        diff.r.fill(0);
        diff.i.fill(0);
        const { r, i } = frames[f];
        let active = false;
        for (let k = 0; k < B; ) {
          if (!masks[f * B + k]) {
            k++;
            continue;
          }
          const lo = k - 1;
          let hi = k + 1;
          while (hi < B && masks[f * B + hi]) hi++;
          for (; k < hi; k++) {
            // Skip partially contaminated windows at the two time edges.
            if (next[k] <= f) {
              let a = f,
                b = f;
              while (a >= 0 && masks[a * B + k]) a--;
              while (b < total && masks[b * B + k]) b++;
              previous[k] = a - 2;
              next[k] = b;
            }
            const a = previous[k],
              b = next[k] + 2;
            const left = a >= 1 && !masks[a * B + k] && !masks[(a - 1) * B + k];
            const right = b + 1 < total && !masks[b * B + k] && !masks[(b + 1) * B + k];
            const vertical = lo >= 0 || hi < B;
            const temporal = (left || right) && (!vertical || opt.direction !== 'frequency');
            const anchored = boundaries.length && (pre > 0 || post + 1 < count);
            if (anchored) {
              const at = start + f;
              const mix = pre <= 0 ? 1 : post + 1 >= count ? 0 : (at - pre) / (post - pre);
              if (mix < 1) predict(boundaries, k, 1, at - pre, 1 - mix, diff);
              if (mix > 0) predict(boundaries, k, 2, at - post, mix, diff);
            } else if (temporal) {
              const mix = left && right ? (f - a) / (b - a) : +right;
              if (left) predict(frames, k, a, f - a, 1 - mix, diff);
              if (right) predict(frames, k, b, f - b, mix, diff);
            }
            if (vertical && (!temporal || opt.direction === 'both')) {
              const low = Math.max(0, lo),
                high = Math.min(B - 1, hi);
              const mix = lo < 0 ? 1 : hi === B ? 0 : (k - lo) / (hi - lo);
              const mag = (1 - mix) * Math.hypot(r[low], i[low]) + mix * Math.hypot(r[high], i[high]);
              const phase = Math.atan2(i[k], r[k]);
              // Combine both estimates in 2D mode. Narrow gaps favor the
              // shorter path, with a nonzero contribution from each axis.
              const weight = temporal ? Math.max(.15,Math.min(.85,(b-a)/(b-a+3*(hi-lo)))) : 1;
              const predicted = Math.hypot(diff.r[k],diff.i[k]);
              const direction = predicted > 1e-12 ? Math.atan2(diff.i[k],diff.r[k]) : phase;
              const magnitude = predicted*(1-weight)+mag*weight;
              diff.r[k] = magnitude * Math.cos(direction);
              diff.i[k] = magnitude * Math.sin(direction);
            } else if (!temporal && !anchored) continue;
            const gain = (masks[f * B + k] * opt.strength) / 25500;
            diff.r[k] = (diff.r[k] - r[k]) * gain;
            diff.i[k] = (diff.i[k] - i[k]) * gain;
            active = changed = true;
          }
        }
        if (active) addDifference(y, (start + f) * H, diff);
      }
      progress(Math.min(1, (base + tile) / count));
    }
  }
  if (!changed) throw Error('No surrounding audio to reconstruct from. Select a smaller region.');
  return y;
}
