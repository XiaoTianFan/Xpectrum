import { yieldToBrowser } from './yield';
import type { PcmAudio } from './pcm';

type Levels = { peak: number; count: number };
const pages = new WeakMap<Float32Array, Levels>();
const recordings = new WeakMap<PcmAudio, Levels>();

export function cachedLevels(audio: PcmAudio) {
  return recordings.get(audio);
}

// A full worker pass has already scanned the exact PCM it returned.
export function rememberLevels(audio: PcmAudio, peak: number, count: number) {
  recordings.set(audio, { peak, count });
}

// One immutable page may belong to several edits. Share the scan between
// the graph, overload warning, normalization and local render results.
export async function sampleLevels(audio: PcmAudio, signal: AbortSignal): Promise<Levels> {
  signal.throwIfAborted();
  const ready = recordings.get(audio);
  if (ready) return ready;
  let deadline = performance.now() + 4;
  let peak = 0,
    count = 0;
  for (const channel of audio.planes)
    for (const samples of channel) {
      signal.throwIfAborted();
      let level = pages.get(samples);
      if (!level) {
        let max = 0,
          overs = 0;
        for (let i = 0; i < samples.length; i++) {
          const value = Math.abs(samples[i]);
          max = Math.max(max, value);
          if (value > 1) overs++;
        }
        level = { peak: max, count: overs };
        pages.set(samples, level);
      }
      peak = Math.max(peak, level.peak);
      count += level.count;
      if (performance.now() >= deadline) {
        await yieldToBrowser();
        deadline = performance.now() + 4;
      }
    }
  signal.throwIfAborted();
  const result = { peak, count };
  recordings.set(audio, result);
  return result;
}
