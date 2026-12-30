import { PAGE_SIZE, type PcmAudio } from '../dsp/pcm';
import type { SpectrogramTimeView } from '../../store';

// Edits replace only changed pages. Keep a small peak index for each
// immutable page, reusable across undo, A/B switching, zoom and pan.
const cache = new WeakMap<Float32Array, Float32Array>();
const group = 128;
const pageSummary = (2 * PAGE_SIZE) / group;

type PeakKernel = {
  memory: WebAssembly.Memory;
  input(): number;
  output(): number;
  peaks(): void;
};
let accelerated: { data: Float32Array; pairs: Float32Array; run: () => void } | undefined;
export async function preparePeaks(bytes: ArrayBuffer) {
  const { instance } = await WebAssembly.instantiate(bytes);
  const mod = instance.exports as unknown as PeakKernel;
  accelerated = {
    data: new Float32Array(mod.memory.buffer, mod.input(), PAGE_SIZE),
    pairs: new Float32Array(mod.memory.buffer, mod.output(), pageSummary + 2),
    run: mod.peaks,
  };
}

function index(page: Float32Array) {
  let peaks = cache.get(page);
  if (peaks) return peaks;
  if (accelerated && page.length === PAGE_SIZE) {
    accelerated.data.set(page);
    accelerated.run();
    peaks = accelerated.pairs.slice();
    cache.set(page, peaks);
    return peaks;
  }
  const size = 2 * Math.floor(page.length / group);
  peaks = new Float32Array(size + 2);
  let min = Infinity,
    max = -Infinity;
  for (let i = 0; i < size; i += 2) {
    const start = (i * group) / 2;
    let low = Infinity,
      high = -Infinity;
    for (let k = start; k < start + group; k += 4) {
      const a = page[k],
        b = page[k + 1],
        c = page[k + 2],
        d = page[k + 3];
      low = Math.min(low, a, b, c, d);
      high = Math.max(high, a, b, c, d);
    }
    peaks[i] = low;
    peaks[i + 1] = high;
    min = Math.min(min, low);
    max = Math.max(max, high);
  }
  // The final pair covers all complete groups. Only a whole page uses
  // this pair. A partial last group is always read at sample precision.
  peaks[size] = min;
  peaks[size + 1] = max;
  cache.set(page, peaks);
  return peaks;
}

export function* peakColumns(
  audio: PcmAudio,
  view: SpectrogramTimeView,
  width: number,
  remap?: (x: number) => number,
  preview?: { from: number; part: Float32Array[]; length: number },
) {
  const start = view.startX * audio.length;
  const step = ((view.endX - view.startX) * audio.length) / width;
  // The caller can only yield to the browser between chunks. At fit zoom
  // even 128 pixels might have to index millions of samples on first draw.
  const batch = Math.max(1, Math.min(128, Math.floor(262144 / Math.max(1, step))));
  const at = (x: number) =>
    remap ? Math.max(0, remap((start + step * x) / audio.length) * audio.length) : start + step * x;
  for (const [channel, pages] of audio.planes.entries()) {
    let boundary = Math.floor(at(0));
    for (let x = 0; x < width; x += batch) {
      const lows = new Float32Array(Math.min(batch, width - x)),
        highs = new Float32Array(lows.length);
      for (let i = 0; i < lows.length; i++) {
        const a = Math.min(audio.length - 1, boundary);
        boundary = Math.floor(at(x + i + 1));
        // For the fast preview the cursor block already has actual PCM.
        // Elsewhere project cached source extrema until the worker finishes.
        if (preview) {
          const stride = (preview.length * (view.endX - view.startX)) / width;
          const left = preview.length * view.startX + (x + i) * stride - preview.from;
          const page = preview.part[channel];
          if (left >= 0 && left + stride <= page.length) {
            let low = Infinity,
              high = -Infinity;
            for (let n = Math.floor(left); n < left + stride; n++) {
              low = Math.min(low, page[n]);
              high = Math.max(high, page[n]);
            }
            lows[i] = low;
            highs[i] = high;
            continue;
          }
        }
        const b = Math.min(audio.length, Math.max(a + 1, boundary));
        if (b === a + 1) {
          lows[i] = highs[i] = pages[Math.floor(a / PAGE_SIZE)][a % PAGE_SIZE];
          continue;
        }
        let lo = Infinity,
          hi = -Infinity;
        // Locate a page once. Its interior is answered by cached peaks.
        // Only the two boundary fragments require individual samples.
        for (let j = a; j < b; ) {
          const pageIndex = Math.floor(j / PAGE_SIZE);
          const page = pages[pageIndex];
          const pageStart = pageIndex * PAGE_SIZE;
          let k = j - pageStart;
          const end = Math.min(PAGE_SIZE, b - pageStart);
          j = pageStart + end;
          if (!k && end === PAGE_SIZE) {
            const peaks = index(page);
            lo = Math.min(lo, peaks[pageSummary]);
            hi = Math.max(hi, peaks[pageSummary + 1]);
            continue;
          }
          if (end - k >= group) {
            const first = Math.ceil(k / group);
            const last = Math.floor(end / group);
            if (last > first) {
              for (; k < first * group; k++) {
                lo = Math.min(lo, page[k]);
                hi = Math.max(hi, page[k]);
              }
              const peaks = index(page);
              for (let g = first * 2; g < last * 2; g += 2) {
                lo = Math.min(lo, peaks[g]);
                hi = Math.max(hi, peaks[g + 1]);
              }
              k = last * group;
            }
          }
          for (; k < end; k++) {
            lo = Math.min(lo, page[k]);
            hi = Math.max(hi, page[k]);
          }
        }
        lows[i] = lo;
        highs[i] = hi;
      }
      yield { channel, x, lows, highs };
    }
  }
}
