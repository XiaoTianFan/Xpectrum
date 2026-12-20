import { passThrough } from './steady';
import { elasticReader } from './elastic';
import { tapeReader, loadRate, type Converter } from './varispeed';
import { createStretch } from '../dsp/stretch';
import { rhythmReader } from './rhythm';
import type { SampleSpan } from '../dsp/audition';
import type { Progress } from './repair';
import { makeWarp, neutralTime, type Pitch, type Stretch, type Point } from './warp';

import { PcmAudio } from '../dsp/pcm';

export type TimeBlock = {
  src: PcmAudio;
  out: Float32Array[];
  offset: number;
  map: Point[];
  rate: number;
  start: number;
  end: number;
  progress: Progress;
};

// Both live monitoring and the offline worker use this same renderer.
// The preview only materializes a bounded ring of blocks that playback requests.
export async function timeReader(
  src: PcmAudio,
  opt: Pitch | Stretch,
  span: SampleSpan,
  init: typeof createStretch = createStretch,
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
  // Rhythm also serves synchronous A/B playback. The portable loops
  // give the same samples when its optional SIMD accelerator is absent.
  const draw: (job: TimeBlock) => void =
    opt.kind === 'stretch' && !opt.preserve
      ? tapeReader(src, map, converter ?? (await loadRate()))
      : passThrough(
          src,
          opt,
          map,
          size,
          opt.kind === 'stretch' && opt.algorithm === 'rhythm'
            ? rhythmReader(src, await init().catch(() => undefined))
            : await elasticReader(src, map, opt.kind === 'pitch' ? opt : undefined, init, converter),
        );
  // Limit first-touch work on a seek. The spectral reader primes
  // overlapping windows around this page before returning any samples.
  const chunk = opt.kind === 'pitch' || (opt.preserve && opt.algorithm === 'music') ? 2048 : 4096;
  function read(
    offset: number,
    count: number,
    progress: Progress = () => {},
    out: Float32Array[] = src.planes.map(() => new Float32Array(count)),
  ) {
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
  init: typeof createStretch = createStretch,
  converter?: Converter,
) {
  if (neutralTime(opt)) return { planes, map: undefined };
  const reader = await timeReader(PcmAudio.fromChannels(planes, rate), opt, span, init, converter);
  // Bound the resampling scratch space even for a multi-hour varispeed edit.
  const output = planes.map(() => new Float32Array(reader.size));
  // Offline calls can batch multiple preview pages. Both paths use
  // the same absolute phase clock, independent of this batch size.
  const stride = 4096;
  for (let i = 0; i < reader.size; i += stride) {
    // Render into the destination pages. Allocating and then copying
    // every page used another full track of buffers over the course of Apply.
    const count = Math.min(stride, reader.size - i);
    reader.read(
      i,
      count,
      undefined,
      output.map((x) => x.subarray(i, i + count)),
    );
    if (i + stride >= reader.size || !(i % (stride * 16))) progress(Math.min(1, (i + stride) / reader.size));
  }
  return { planes: output, map: reader.map };
}

// Match Recordings uses absolute seconds, without normalizing pins to the
// duration sliders. Overlaps persist across page boundaries.
export function alignedStream(src: PcmAudio, map: Point[]) {
  const rate = src.sampleRate;
  const length = Math.round(map.at(-1).y * rate);
  const draw = passThrough(src, undefined, map, length, rhythmReader(src));
  const chunk = 4096;
  return PcmAudio.stream(
    rate,
    src.numberOfChannels,
    length,
    chunk,
    (start, count) => {
      const out = src.planes.map(() => new Float32Array(count));
      draw({ src, out, offset: start, map, rate, start, end: start + count, progress: () => {} });
      return out;
    },
    'continuous',
  );
}
