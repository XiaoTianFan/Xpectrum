import { tapeReader, loadRate, type Converter } from './varispeed';
import type initStretch from 'virtual:offline-stretch';
import { bestLag } from '../dsp/playbackRate';
import type { SampleSpan } from '../dsp/audition';
import type { Progress } from './repair';
import { makeWarp, neutralTime, mapTime, segment, type Pitch, type Stretch, type Point } from './warp';

import { PcmAudio } from '../dsp/pcm';

type StretchModule = Awaited<ReturnType<typeof initStretch>>;
type Job = {
  src: PcmAudio;
  out: Float32Array[];
  offset: number;
  map: Point[];
  rate: number;
  start: number;
  end: number;
  progress: Progress;
};

// Keep the synthesis state between adjacent requests. A seek only primes
// the transform latency, regardless of the duration before the cursor.
function spectralReader(src: PcmAudio, wasm: StretchModule, pitch?: Pitch) {
  const rate = src.sampleRate,
    channels = src.numberOfChannels;
  wasm._main();
  wasm._presetDefault(channels, rate);
  const delay = wasm._outputLatency(),
    size = wasm._inputLatency() + delay;
  const base = wasm._setBuffers(channels, size);
  const page = (c: number) => new Float32Array(wasm.HEAP8.buffer, base + 4 * c * size, size);
  const block = Math.min(256, Math.round(rate * 0.005));
  let next = -1;
  return ({ out, offset, map, start, end, progress }: Job) => {
    const seek = next !== start;
    if (seek) wasm._reset();
    const first = seek ? start - delay : start;
    for (let p = first; p < end; p += block) {
      const t = (p + delay) / rate;
      const k = segment(map, t, true);
      const speed = (map[k + 1].x - map[k].x) / (map[k + 1].y - map[k].y);
      const at = Math.round(mapTime(map, t, true) * rate) - delay;
      const shift = pitch
        ? pitch.semitones +
          pitch.cents / 100 +
          (pitch.automate ? mapTime(pitch.line, Math.max(0, Math.min(1, t / src.duration))) : 0)
        : 0;
      wasm._setTransposeSemitones(shift, 0.5);
      for (let c = 0; c < channels; c++) {
        const dst = page(c);
        const a = Math.max(0, at),
          b = Math.min(src.length, at + size);
        if (b - a !== size) dst.fill(0);
        if (a < b) src.copyTo(dst, a - at, c, a, b - a);
      }
      const n = Math.min(block, end - p);
      wasm._seek(size, speed);
      wasm._process(0, n);
      if (p + n > start)
        for (let c = 0; c < channels; c++)
          out[c].set(page(c + channels).subarray(Math.max(0, start - p), n), Math.max(start, p) - offset);
      if ((p - first) % (64 * block) === 0) progress(Math.max(0, (p - start) / (end - start)));
    }
    next = end;
  };
}

// Short linked waveform overlaps avoid smearing percussive hits over an FFT
// window. Reuse the transport's normalized cross-correlation lag search.
function rhythmReader(src: PcmAudio) {
  const hop = Math.round(src.sampleRate * 0.012);
  const tail = src.planes.map(() => new Float32Array(hop));
  const work = src.planes.map(() => new Float32Array(hop * 3));
  const mix = Float32Array.from({ length: hop }, (_, j) => 0.5 - 0.5 * Math.cos((Math.PI * j) / hop));
  let next = -1;
  return ({ out, offset, map, rate, start, end, progress }: Job) => {
    for (let p = start; p < end; p += hop) {
      const center = Math.round(mapTime(map, p / rate, true) * rate);
      const first = Math.max(0, center - Math.floor(hop / 2));
      const limit = Math.min(hop, Math.max(0, src.length - first - hop));
      for (let c = 0; c < out.length; c++) src.read(c, first, hop * 3, work[c]);
      const lag =
        p !== next
          ? center - first
          : bestLag(tail, work, Math.min(limit, center - first), limit, Math.max(1, Math.round(rate / 8000)));
      const count = Math.min(hop, end - p);
      for (let c = 0; c < out.length; c++) {
        for (let j = 0; j < count; j++) {
          const a = p !== next ? 1 : mix[j];
          out[c][p - offset + j] = work[c][lag + j] * a + tail[c][j] * (1 - a);
        }
        tail[c].set(work[c].subarray(lag + count, lag + count + hop));
      }
      next = p + count;
      if ((p - start) % (hop * 32) === 0) progress((p - start) / (end - start));
    }
  };
}

// Both live monitoring and the offline worker use this same renderer.
// The preview only materializes a bounded ring of blocks that playback requests.
export async function timeReader(
  src: PcmAudio,
  opt: Pitch | Stretch,
  span: SampleSpan,
  init: typeof initStretch,
  converter?: Converter,
) {
  const { length, sampleRate: rate } = src;
  const map =
    opt.kind === 'stretch'
      ? makeWarp(opt, span, rate, length)
      : [
          { x: 0, y: 0 },
          { x: src.duration, y: src.duration },
        ];
  const size = Math.round(map.at(-1).y * rate);
  if (size * src.numberOfChannels > 160_000_000) throw Error('The result is too large. Reduce the duration.');
  // The curve's 50–200% local range and 25–400% base already enforce
  // these limits, including when the final length rounds to a whole sample.
  if (opt.kind === 'stretch' && opt.mode === 'interval')
    for (let i = 1; i < map.length; i++) {
      const ratio = (map[i].y - map[i - 1].y) / (map[i].x - map[i - 1].x);
      if (!(ratio >= 0.12499 && ratio <= 8.00001))
        throw Error('Move pins farther apart. Each interval supports ⅛× to 8× duration.');
    }
  const start = span.start,
    end = size - (length - span.end);
  const fade = Math.min(Math.round(rate * 0.005), Math.floor(Math.min(end - start, span.end - start) / 2));
  const draw: (job: Job) => void =
    opt.kind === 'stretch' && !opt.preserve
      ? tapeReader(src, map, converter ?? (await loadRate()))
      : opt.kind === 'stretch' && opt.algorithm === 'rhythm'
        ? rhythmReader(src)
        : spectralReader(src, await init(), opt.kind === 'pitch' ? opt : undefined);
  const chunk =
    opt.kind === 'stretch' && opt.preserve && opt.algorithm === 'rhythm' ? 8 * Math.round(rate * 0.012) : 4096;
  function read(offset: number, count: number, progress: Progress = () => {}) {
    const out = src.planes.map(() => new Float32Array(count));
    const first = Math.max(offset, start),
      last = Math.min(offset + count, end);
    if (last > first) draw({ src, out, offset, map, rate, start: first, end: last, progress });
    for (let c = 0; c < out.length; c++) {
      if (offset < start) src.copyTo(out[c], 0, c, offset, Math.min(count, start - offset));
      if (offset + count > end) {
        const p = Math.max(offset, end);
        src.copyTo(out[c], p - offset, c, span.end + p - end, offset + count - p);
      }
      const blend = (pos: number, source: number, reverse: boolean) => {
        if (pos >= last || pos + fade <= first) return;
        const original = src.read(c, source, fade);
        for (let j = Math.max(first - pos, 0); j < Math.min(last - pos, fade); j++) {
          const a = 0.5 + 0.5 * Math.cos((Math.PI * (reverse ? fade - j - 1 : j)) / fade);
          const i = pos - offset + j;
          out[c][i] += a * (original[j] - out[c][i]);
        }
      };
      if (start > 0) blend(start, start, false);
      if (end < size) blend(end - fade, span.end - fade, true);
    }
    return out;
  }
  return { read, size, chunk, map: opt.kind === 'stretch' ? map : undefined };
}

export async function retime(
  planes: Float32Array[],
  rate: number,
  opt: Pitch | Stretch,
  span: SampleSpan,
  progress: Progress,
  init: typeof initStretch,
  converter?: Converter,
) {
  if (neutralTime(opt)) return { planes, map: undefined };
  const reader = await timeReader(PcmAudio.fromChannels(planes, rate), opt, span, init, converter);
  // Bound the resampling scratch space even for a multi-hour varispeed edit.
  const output = planes.map(() => new Float32Array(reader.size));
  // Keep synthesis boundaries identical to uninterrupted preview playback.
  const stride = reader.chunk;
  for (let i = 0; i < reader.size; i += stride) {
    const part = reader.read(i, Math.min(stride, reader.size - i));
    part.forEach((channel, c) => output[c].set(channel, i));
    if (i + stride >= reader.size || !(i % (stride * 16))) progress(Math.min(1, (i + stride) / reader.size));
  }
  return { planes: output, map: reader.map };
}

// Match Recordings uses absolute seconds, without normalizing pins to the
// duration sliders. Chunk boundaries must land on whole synthesis hops.
export function alignedStream(src: PcmAudio, map: Point[]) {
  const rate = src.sampleRate;
  const length = Math.round(map.at(-1).y * rate);
  const draw = rhythmReader(src);
  const chunk = 8 * Math.round(rate * 0.012);
  return PcmAudio.stream(rate, src.numberOfChannels, length, chunk, (start, count) => {
    const out = src.planes.map(() => new Float32Array(count));
    draw({ src, out, offset: start, map, rate, start, end: start + count, progress: () => {} });
    return out;
  });
}
