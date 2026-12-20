import type { Acceleration } from './recurrent';
import { Resampler } from '../export/render';
import type { StemModel } from './mix';

export const MODEL_RATE = 44100;
export const FFT_SIZE = 4096;
export const HOP = 1024;
export const BINS = FFT_SIZE / 2 + 1;

// Keep three hops of context beyond each crossfade for the inverse transform
// and sample-rate conversion. All offsets stay on one absolute sample clock.
export const nativeHop = (rate: number) =>
  2 ** Math.max(8, Math.min(12, Math.round(Math.log2((HOP * rate) / MODEL_RATE))));

export function segments(length: number, rate: number, model: StemModel) {
  const native = model === 'lite';
  const hop = native ? nativeHop(rate) : HOP;
  const margin = 3 * hop;
  const ratio = native ? 1 : rate / MODEL_RATE;
  const total = Math.max(1, Math.round(length / ratio));
  const fixed = model === 'scnet';
  // Align Lite's stride with native PCM pages. Bound per-worker scratch at
  // high sample rates and keep the same 32-hop blend across each seam.
  const maxFrames = native ? Math.min(384, 262144 / hop) + 32 + 7 : fixed ? 192 : 320;

  const overlap = (fixed ? 36 : native ? 32 : 56) * hop;
  const span = (maxFrames - 1) * hop - 2 * margin;
  const maxStride = span - overlap;
  // SCNet always consumes 192 frames. Share unused tail context across
  // the existing windows so they see real audio and overlap more. A
  // minimum stride keeps two nearly identical windows from lining up.
  const intervals = Math.max(1, Math.ceil((total - span) / maxStride));
  const stride = fixed ? Math.max(overlap, Math.ceil((total - span) / intervals)) : maxStride;
  const pad = ratio === 1 ? 0 : Math.ceil(48 * Math.max(1, ratio));
  const jobs = [];
  for (let base = 0; ; base += stride) {
    // Both recurrent networks support variable-length input. Only pad the tail to its minimum context.
    const frames = fixed
      ? maxFrames
      : Math.min(maxFrames, Math.max(native ? 48 : 96, Math.ceil((total - base) / hop) + 7));
    const size = (frames - 1) * hop;
    const usable = size - 2 * margin;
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
        fade: base === 0 ? 0 : Math.round((base + span - stride) * ratio) - from,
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

export function converters(rate: number, model: StemModel = 'umx', accelerator?: Pick<Acceleration, 'convert'>) {
  if (model === 'lite') rate = MODEL_RATE; // use a 1:1 clock in both directions
  const input = new Resampler(rate / MODEL_RATE);
  const output = new Resampler(MODEL_RATE / rate);
  return {
    read(planes: Float32Array[], j: Segment) {
      const chunk = { start: j.start, length: j.end - j.start, offset: j.first, count: j.last - j.first };
      const converted =
        accelerator && rate !== MODEL_RATE
          ? accelerator.convert(planes, rate / MODEL_RATE, chunk.start, chunk.offset, chunk.count)
          : input.convert(planes, chunk);
      return converted.map((x) => {
        if (x.length === j.size) return x;
        const padded = new Float32Array(j.size);
        const first = j.first - j.offset;
        padded.set(x, first);
        for (let i = 0; i < first; i++) padded[i] = x[reflect(i - first, x.length)];
        for (let i = first + x.length; i < j.size; i++) padded[i] = x[reflect(i - first, x.length)];
        return padded;
      });
    },
    write(planes: Float32Array[], j: Segment) {
      const chunk = { start: j.offset, length: j.size, offset: j.from, count: j.to - j.from };
      if (rate === MODEL_RATE) return planes.map((x) => x.subarray(j.from - j.offset, j.to - j.offset));
      if (accelerator) return accelerator.convert(planes, MODEL_RATE / rate, chunk.start, chunk.offset, chunk.count);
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
