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
export function pageLevels(samples: Float32Array): Levels {
  const known = pages.get(samples);
  if (known) return known;
  let peak = 0,
    count = 0;
  for (let i = 0; i < samples.length; i++) {
    const value = Math.abs(samples[i]);
    peak = Math.max(peak, value);
    if (value > 1) count++;
  }
  const level = { peak, count };
  pages.set(samples, level);
  return level;
}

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
      const level = pageLevels(samples);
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
