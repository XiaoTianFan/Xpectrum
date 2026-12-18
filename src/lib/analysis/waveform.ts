import { PAGE_SIZE, type PcmAudio } from '../dsp/pcm';
import type { SpectrogramTimeView } from '../../store';

// Edits replace only changed pages. Keep a small peak index for each
// immutable page, reusable across undo, A/B switching, zoom and pan.
const cache = new WeakMap<Float32Array, Float32Array>();
const group = 128;

function index(page: Float32Array) {
  let peaks = cache.get(page);
  if (peaks) return peaks;
  peaks = new Float32Array(2 * Math.floor(page.length / group));
  for (let i = 0; i < peaks.length; i += 2) {
    const start = i * group / 2;
    let low = Infinity, high = -Infinity;
    for (let k = start; k < start + group; k++) {
      low = Math.min(low, page[k]);
      high = Math.max(high, page[k]);
    }
    peaks[i] = low;
    peaks[i + 1] = high;
  }
  cache.set(page, peaks);
  return peaks;
}

export function* peakColumns(audio: PcmAudio, view: SpectrogramTimeView, width: number) {
  const start = view.startX * audio.length;
  const step = (view.endX - view.startX) * audio.length / width;
  for (const [channel, pages] of audio.planes.entries()) {
    for (let x = 0; x < width; x += 128) {
      const lows = new Float32Array(Math.min(128, width - x)), highs = new Float32Array(lows.length);
      for (let i = 0; i < lows.length; i++) {
        const a = Math.min(audio.length - 1, Math.floor(start + step * (x + i)));
        const b = Math.min(audio.length, Math.max(a + 1, Math.floor(start + step * (x + i + 1))));
        let lo = Infinity, hi = -Infinity;
        for (let j = a; j < b;) {
          const page = pages[Math.floor(j / PAGE_SIZE)];
          const at = j % PAGE_SIZE;
          if (!(at % group) && j + group <= b) {
            const peaks = index(page);
            lo = Math.min(lo, peaks[at / group * 2]);
            hi = Math.max(hi, peaks[at / group * 2 + 1]);
            j += group;
          } else {
            lo = Math.min(lo, page[at]);
            hi = Math.max(hi, page[at]);
            j++;
          }
        }
        lows[i] = lo;
        highs[i] = hi;
      }
      yield { channel, x, lows, highs };
    }
  }
}
