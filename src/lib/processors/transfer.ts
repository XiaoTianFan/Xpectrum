import type { LocalEdit } from './localEdit';
import type { PcmAudio } from '../dsp/pcm';

// Only transfer copies. Long sessions can contain hundreds of MB of PCM.
// Keep input and playback responsive and let an obsolete request stop
// before allocating or copying its remaining channels.
export async function copyForWorker(audio: PcmAudio, signal: AbortSignal, plan?: LocalEdit) {
  const chunk = 512 * 1024;
  const channels = audio.numberOfChannels;
  const length = plan?.size ?? audio.length;
  const blocks = plan?.input ?? [{ at: 0, start: 0, end: length }];
  signal.throwIfAborted();
  if (!plan && channels * length <= chunk * 2) return audio.planes.map((_, c) => audio.read(c));
  const scheduler = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler;
  const planes: Float32Array[] = [];
  let deadline = performance.now() + 4;
  for (let c = 0; c < channels; c++) {
    const plane = new Float32Array(length);
    for (const { start, end, at } of blocks)
      for (let i = start; i < end; i += chunk) {
        const offset = at + i - start;
        audio.copyTo(plane, offset, c, i, Math.min(chunk, end - i));
        if (performance.now() >= deadline && (offset + chunk < length || c + 1 < channels)) {
          if (scheduler?.yield) await scheduler.yield();
          else await new Promise<void>((resolve) => setTimeout(resolve, 0));
          signal.throwIfAborted();
          deadline = performance.now() + 4;
        }
      }
    planes.push(plane);
  }
  return planes;
}
