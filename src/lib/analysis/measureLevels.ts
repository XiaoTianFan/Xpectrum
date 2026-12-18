import type { PcmAudio } from '../dsp/pcm';
import type { TrackLevel } from './trackLevel';

// PCM is immutable, including the individual versions in an undo history.
// Never reuse measurements of a solo, L/R or mid/side analysis for the mix.
export const trackLevels = new WeakMap<PcmAudio, TrackLevel>();

function scanWorker(worker: Worker, audio: PcmAudio, signal: AbortSignal, progress: (samples: number) => void) {
  return new Promise<TrackLevel>((resolve, reject) => {
    let offset = 0;
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    function next() {
      try {
        const count = Math.min(131072, audio.length - offset);
        const planes = audio.planes.map((_, channel) => audio.read(channel, offset, count));
        const rate = offset === 0 ? audio.sampleRate : undefined;
        offset += count;
        worker.postMessage({ rate, planes, last: offset === audio.length }, planes.map(p => p.buffer));
      } catch (error) { reject(error); }
    }
    worker.onerror = worker.onmessageerror = () => reject(new Error('Loudness worker unavailable'));
    worker.onmessage = ({ data }) => {
      progress(offset);
      if (!data) return next();
      signal.removeEventListener('abort', abort);
      resolve(data);
    };
    next();
  });
}

// Single worker, one outstanding block at a time, regardless of track count.
export async function measureLevels(buffers: PcmAudio[], signal: AbortSignal, progress: (fraction: number) => void) {
  const pending = [...new Set(buffers)].filter(audio => !trackLevels.has(audio));
  const total = pending.reduce((sum, audio) => sum + audio.length, 0);
  let worker: Worker | undefined;
  let done = 0;
  try {
    signal.throwIfAborted();
    if (pending.length && typeof Worker !== 'undefined') {
      try { worker = new Worker(new URL('./level.worker.ts', import.meta.url), { type: 'module' }); }
      catch { /* Embedded browsers may disable workers. */ }
    }
    for (const audio of pending) {
      signal.throwIfAborted();
      if (worker) {
        try {
          const result = await scanWorker(worker, audio, signal, n => progress((done + n) / total));
          signal.throwIfAborted();
          trackLevels.set(audio, result);
        } catch {
          signal.throwIfAborted();
          worker.terminate();
          worker = undefined;
        }
      }
      if (!worker) {
        const { levelScan } = await import('./trackLevel');
        const scan = levelScan(audio.sampleRate);
        for (let i = 0; i < audio.planes[0].length; i++) {
          signal.throwIfAborted();
          const planes = audio.planes.map(p => p[i]);
          scan.push(planes);
          done += planes[0].length;
          if (i % 4 === 3) {
            progress(done / total);
            await new Promise(resolve => setTimeout(resolve, 0));
          }
        }
        trackLevels.set(audio, scan.finish());
      } else done += audio.length;
      progress(done / total);
    }
  } finally { worker?.terminate(); }
}
