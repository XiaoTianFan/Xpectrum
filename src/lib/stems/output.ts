import { PAGE_SIZE, PcmAudio } from '../dsp/pcm';
import { estimated, type Separation, type StemModel } from './mix';
import type { Segment } from './segments';

type Range = Pick<Segment, 'from' | 'to' | 'fade'>;
export type Piece = Range & { samples: Float32Array[] };

// Keep the overlap and the two partial pages separate from the pages we
// adopt. Otherwise a view into a worker result retains every discarded
// margin and duplicated crossfade for the lifetime of the recording.
// For Lite these are the only copies out of the reusable WebAssembly heap.
export function transferablePieces(samples: Float32Array[], { from, to, fade }: Range) {
  const first = Math.min(to, Math.ceil((from + fade) / PAGE_SIZE) * PAGE_SIZE);
  const last = Math.floor(to / PAGE_SIZE) * PAGE_SIZE;
  const pieces: Piece[] = [];
  let start = from;
  for (const end of [first, last, to]) {
    if (end <= start) continue;
    const block = samples.map((x) => x.slice(start - from, end - from));
    pieces.push({ from: start, to: end, fade: start === from ? fade : 0, samples: block });
    start = end;
  }
  return pieces;
}

// Grow the output as sections arrive. Avoid reserving three full recordings
// before the download, and keep the final buffers in the editor's page format.
export function stemOutput(source: PcmAudio) {
  const { length, numberOfChannels: count, sampleRate } = source;
  const channels: Float32Array[][] = Array.from({ length: estimated.length * count }, () => []);
  let fadeIn = new Float32Array(0);
  let written = 0;
  return {
    append(part: Float32Array[], { from, to, fade }: Range) {
      if (
        from + fade !== written ||
        to > length ||
        part.length !== channels.length ||
        part.some((x) => x.length !== to - from)
      )
        throw Error('Unexpected stem length. Try another mode.');
      if (fade && fadeIn.length !== fade) {
        fadeIn = new Float32Array(fade);
        for (let i = 0; i < fade; i++) fadeIn[i] = 0.5 - 0.5 * Math.cos((Math.PI * i) / fade);
      }
      for (let c = 0; c < part.length; c++) {
        const pages = channels[c],
          x = part[c];
        for (let i = 0; i < x.length; ) {
          const start = from + i;
          const offset = start % PAGE_SIZE;
          const index = Math.floor(start / PAGE_SIZE);
          const size = Math.min(PAGE_SIZE, length - start + offset);
          const n = Math.min(size - offset, x.length - i);
          // Adopt whole pages from the transferred worker output. Only the
          // overlapping tails and partial pages require sample-by-sample work.
          if (!offset && n === size && i >= fade && !pages[index]) {
            pages[index] = x.subarray(i, i + n);
            i += n;
            continue;
          }
          const page = (pages[index] ??= new Float32Array(size));
          const overlap = Math.min(n, Math.max(0, fade - i));
          for (let k = 0; k < overlap; k++) page[offset + k] += fadeIn[i + k] * (x[i + k] - page[offset + k]);
          if (n > overlap) page.set(x.subarray(i + overlap, i + n), offset + overlap);
          i += n;
        }
      }
      written = to;
    },
    finish(model: StemModel): Separation {
      if (written !== length) throw Error('The separator stopped before the end of the track.');
      return {
        model,
        tracks: estimated.map((_, s) =>
          PcmAudio.fromPages(channels.slice(s * count, (s + 1) * count), sampleRate, length),
        ),
      };
    },
  };
}
