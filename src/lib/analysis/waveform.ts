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

export function* peakColumns(audio: PcmAudio, view: SpectrogramTimeView, width: number, remap?:(x:number)=>number,
  preview?:{from:number;part:Float32Array[];length:number}) {
  const start = view.startX * audio.length;
  const step = (view.endX - view.startX) * audio.length / width;
  // The caller can only yield to the browser between chunks. At fit zoom
  // even 128 pixels might have to index millions of samples on first draw.
  const batch = Math.max(1, Math.min(128, Math.floor(262144 / Math.max(1, step))));
  const at=(x:number)=>remap?Math.max(0,remap((start+step*x)/audio.length)*audio.length):start+step*x;
  for (const [channel, pages] of audio.planes.entries()) {
    for (let x = 0; x < width; x += batch) {
      const lows = new Float32Array(Math.min(batch, width - x)), highs = new Float32Array(lows.length);
      for (let i = 0; i < lows.length; i++) {
        // For the fast preview the cursor block already has actual PCM.
        // Elsewhere project cached source extrema until the worker finishes.
        if(preview) {
          const stride=preview.length*(view.endX-view.startX)/width;
          const left=preview.length*view.startX+(x+i)*stride-preview.from;
          const page=preview.part[channel];
          if(left>=0 && left+stride<=page.length) {
            let low=Infinity, high=-Infinity;
            for(let n=Math.floor(left);n<left+stride;n++){
              low=Math.min(low,page[n]);high=Math.max(high,page[n]);
            }
            lows[i]=low;highs[i]=high;continue;
          }
        }
        const a = Math.min(audio.length - 1, Math.floor(at(x+i)));
        const b = Math.min(audio.length, Math.max(a + 1, Math.floor(at(x+i+1))));
        let lo = Infinity, hi = -Infinity;
        for (let j = a; j < b;) {
          const page = pages[Math.floor(j / PAGE_SIZE)];
          const at = j % PAGE_SIZE;
          if (!(at % group) && j + group <= b) {
            const peaks = index(page);
            const end = Math.min(peaks.length, 2 * Math.floor((at + b - j) / group));
            for (let p = at / group * 2; p < end; p += 2) {
              lo = Math.min(lo, peaks[p]);
              hi = Math.max(hi, peaks[p + 1]);
              j += group;
            }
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
