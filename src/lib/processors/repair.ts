import { repairTime } from './timeRepair';
import { auditionSpans } from '../dsp/playbackLoop';
import { batchSize, Frames } from './frames';
import { javascriptKernel, type Kernel } from '../dsp/kernel';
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

// Use the local median on each flank so one loud neighbour (or leakage
// from the selected tone) cannot fill an entire hole with a new whistle.
function flank(frame: Spectrum, mask: Uint8Array, offset: number, k: number, direction: number, scratch: Float64Array) {
  let n = 0;
  for (; k >= 0 && k < B && !mask[offset + k] && n < 5; k += direction) {
    const p = frame.r[k] ** 2 + frame.i[k] ** 2;
    let j = n++;
    while (j > 0 && p < scratch[j - 1]) {
      scratch[j] = scratch[j - 1];
      j--;
    }
    scratch[j] = p;
  }
  return n ? Math.sqrt(scratch[(n - 1) >> 1]) : 0;
}

function advance(a: Spectrum, b: Spectrum, k: number, distance: number) {
  const phase = Math.atan2(a.i[k], a.r[k]);
  return phase + distance * (phase - Math.atan2(b.i[k], b.r[k]));
}

function spectral(x: Float32Array, rate: number, opt: Repair, region: Region, progress: Progress, kernel: Kernel) {
  const { selections, inverted } = region;
  const count = Math.ceil(x.length / H);
  const spans = inverted ? [{ start: 0, end: count }] : editSpans(selections, count, 1);
  const rows = melMap(rate, B).rows;
  const source = new Frames(kernel),
    delta = new Frames(kernel);
  const context = 80;
  const mask = new Uint8Array(B * (batchSize + 2 * context));
  const previous = new Int32Array(B),
    next = new Int32Array(B);
  const scratch = new Float64Array(5);
  const y = x.slice();
  let changed = false;
  for (const span of spans) {
    // Include every synthesis window touching a file edge. Replicate
    // only the edge mask, never the damaged PCM.
    const last = span.end === count ? count + 2 : span.end;
    for (let base = span.start === 0 ? -1 : span.start; base < last; base += batchSize) {
      const size = Math.min(last - base, batchSize);
      const low = Math.max(0, base - context),
        high = Math.min(count, base + size + context);
      const total = high - low;
      fillMask(selections, low, total, count, rows, mask);
      if (inverted) for (let i = 0; i < total * B; i++) mask[i] = 255 - mask[i];
      source.read(x, base * H, size);
      const cache = new Map<number, Spectrum>();
      const get = (p: number) => {
        if (p >= base && p < base + size) return source.bins[p - base];
        let frame = cache.get(p);
        if (!frame) {
          frame = spectrum();
          analyze(x, p * H, frame);
          cache.set(p, frame);
        }
        return frame;
      };
      previous.fill(-1);
      next.fill(0);
      let active = false;
      for (let j = 0; j < size; j++) {
        const at = base + j,
          f = Math.max(0, Math.min(count - 1, at)) - low;
        const offset = f * B;
        const frame = source.bins[j],
          diff = delta.bins[j];
        diff.r.fill(0);
        diff.i.fill(0);
        for (let k = 0; k < B; ) {
          if (!mask[offset + k]) {
            k++;
            continue;
          }
          const lo = k - 1;
          let hi = k + 1;
          while (hi < B && mask[offset + hi]) hi++;
          const vertical = lo >= 0 || hi < B;
          const horizontal = !vertical || opt.direction !== 'frequency';
          const below = vertical ? flank(frame, mask, offset, lo, -1, scratch) : 0;
          const above = vertical ? flank(frame, mask, offset, hi, 1, scratch) : 0;
          for (; k < hi; k++) {
            if (horizontal && next[k] <= f) {
              let a = f,
                b = f;
              while (a >= 0 && mask[a * B + k]) a--;
              while (b < total && mask[b * B + k]) b++;
              previous[k] = a - 2;
              next[k] = b;
            }
            const a = previous[k],
              b = next[k] + 2;
            const left = horizontal && a >= 1 && !mask[a * B + k] && !mask[(a - 1) * B + k];
            const right = horizontal && b + 1 < total && !mask[b * B + k] && !mask[(b + 1) * B + k];
            const temporal = left || right;
            if (!temporal && !vertical) continue;
            let real = 0,
              imag = 0;
            if (temporal) {
              const mix = left && right ? (at - low - a) / (b - a) : +right;
              if (left) {
                const l = get(low + a),
                  phase = advance(l, get(low + a - 1), k, at - low - a);
                const mag = Math.hypot(l.r[k], l.i[k]) * (1 - mix);
                real = mag * Math.cos(phase);
                imag = mag * Math.sin(phase);
              }
              if (right) {
                const r = get(low + b),
                  phase = advance(r, get(low + b + 1), k, low + b - at);
                const mag = Math.hypot(r.r[k], r.i[k]) * mix;
                real += mag * Math.cos(phase);
                imag += mag * Math.sin(phase);
              }
            }
            if (vertical && (!temporal || opt.direction === 'both')) {
              const mix = lo < 0 ? 1 : hi === B ? 0 : (k - lo) / (hi - lo);
              const mag = (1 - mix) * below + mix * above;
              const weight = temporal ? Math.max(0.15, Math.min(0.85, (b - a) / (b - a + 3 * (hi - lo)))) : 1;
              const predicted = Math.hypot(real, imag);
              const norm = predicted > 1e-12 ? predicted : Math.hypot(frame.r[k], frame.i[k]);
              const gain = norm ? (predicted * (1 - weight) + mag * weight) / norm : 0;
              real = (predicted > 1e-12 ? real : frame.r[k]) * gain;
              imag = (predicted > 1e-12 ? imag : frame.i[k]) * gain;
            }
            const gain = (mask[offset + k] * opt.strength) / 25500;
            diff.r[k] = (real - frame.r[k]) * gain;
            diff.i[k] = (imag - frame.i[k]) * gain;
            if (k === B - 1) diff.r[B] = -frame.r[B] * gain;
            active = changed = true;
          }
        }
      }
      if (active) delta.add(y, base * H, size);
      progress(Math.min(1, (base + size) / count));
    }
  }
  if (!changed) throw Error('No surrounding audio to reconstruct from. Select a smaller region.');
  return y;
}

export function repair(
  x: Float32Array,
  rate: number,
  opt: Repair,
  region: Region,
  progress: Progress,
  kernel?: Kernel,
) {
  const { selections, inverted } = region;
  if (!selections.length) throw Error('Draw a region on the spectrogram first.');
  if (!opt.strength) return x;
  if (
    selections.every(
      (s) =>
        s.type === 'time' ||
        (s.type === 'rectangle' && Math.min(s.startY, s.endY) <= 0 && Math.max(s.startY, s.endY) >= 1),
    )
  ) {
    const spans = auditionSpans(
      selections.map((s) => ({ ...s, type: 'time' })),
      x.length,
      inverted ? 'invert' : 'solo',
      false,
    );
    return repairTime(x, rate, spans, opt.strength, progress, kernel);
  }
  return spectral(x, rate, opt, region, progress, kernel ?? javascriptKernel());
}
