import { Resampler } from '../export/render';
import type { StemModel } from './mix';

export const MODEL_RATE = 44100;
export const FFT_SIZE = 4096;
export const HOP = 1024;
export const BINS = FFT_SIZE / 2 + 1;

// Keep three hops of context beyond each crossfade for the inverse transform
// and sample-rate conversion. All offsets stay on one absolute sample clock.
const margin = 3 * HOP;

export function segments(length: number, rate: number, model: StemModel) {
  const ratio = rate / MODEL_RATE;
  const total = Math.max(1, Math.round(length / ratio));
  const fast = model === 'umx';
  const frames = fast ? Math.min(320, Math.max(96, Math.ceil(total / HOP) + 7)) : 192;
  const size = (frames - 1) * HOP;
  const usable = size - 2 * margin;
  const overlap = (fast ? 56 : 36) * HOP;
  const stride = usable - overlap;
  const pad = ratio === 1 ? 0 : Math.ceil(48 * Math.max(1, ratio));
  const jobs = [];
  for (let base = 0; ; base += stride) {
    const offset = base - margin;
    const first = Math.max(0, offset);
    const last = Math.min(total, offset + size);
    const start = Math.max(0, Math.floor(first * ratio) - pad);
    const end = Math.min(length, Math.ceil(last * ratio) + pad);
    const from = Math.round(base * ratio);
    const final = base + usable >= total;
    const to = final ? length : Math.min(length, Math.round((base + usable) * ratio));
    if (to > from)
      jobs.push({
        first,
        last,
        start,
        end,
        from,
        to,
        offset,
        size,
        frames,
        fade: base === 0 ? 0 : Math.round((base + overlap) * ratio) - from,
      });
    if (final) break;
  }
  return jobs;
}

export type Segment = ReturnType<typeof segments>[number];

export function reflect(index: number, length: number) {
  if (index >= 0 && index < length) return index;
  if (length <= 1) return 0;
  const period = 2 * (length - 1);
  const n = Math.abs(index) % period;
  return Math.min(n, period - n);
}

export function converters(rate: number) {
  const input = new Resampler(rate / MODEL_RATE);
  const output = new Resampler(MODEL_RATE / rate);
  return {
    read(planes: Float32Array[], j: Segment) {
      const chunk = { start: j.start, length: j.end - j.start, offset: j.first, count: j.last - j.first };
      return input.convert(planes, chunk).map((x) => {
        if (x.length === j.size) return x;
        return Float32Array.from({ length: j.size }, (_, i) => x[reflect(i + j.offset - j.first, x.length)]);
      });
    },
    write(planes: Float32Array[], j: Segment) {
      const chunk = { start: j.offset, length: j.size, offset: j.from, count: j.to - j.from };
      if (rate === MODEL_RATE) return planes.map((x) => x.subarray(margin, margin + chunk.count));
      return output.convert(planes, chunk);
    },
  };
}

// The overlap holds both model predictions. Complementary raised-cosine
// weights avoid a change in gain at a seam even for identical estimates.
export function joinSegment(dst: Float32Array[], part: Float32Array[], job: Segment) {
  const { from, fade } = job;
  const weight = Float32Array.from({ length: fade }, (_, i) => 0.5 - 0.5 * Math.cos((Math.PI * i) / fade));
  for (let c = 0; c < dst.length; c++) {
    const x = part[c],
      y = dst[c];
    for (let i = 0; i < fade; i++) y[from + i] += weight[i] * (x[i] - y[from + i]);
    y.set(x.subarray(fade), from + fade);
  }
}
