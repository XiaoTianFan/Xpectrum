import type { PcmAudio } from '../dsp/pcm';
import type { Block } from './extract';
import { layout, type Options, type Result } from './model';

// Only these owned strips cross the worker boundary. Include the two
// half-window halos, and keep the final partial hop for integrated energy.
export function inputBlock(audio: PcmAudio, options: Options, first: number, count: number, hop: number, window: number): Block {
  const start = Math.max(0, first * hop - window/2);
  const end = Math.min(audio.length, (first + count) * hop + Math.max(0, window/2-hop));
  const a = audio.read(0, start, end-start);
  if (audio.numberOfChannels < 2 || options.input === 'left') return { first, count, start, planes: [a] };
  const b = audio.read(1, start, end-start);
  if (options.input === 'source') return { first, count, start, planes: [a,b] };
  if (options.input === 'right') return { first, count, start, planes: [b] };
  const sign = options.input === 'side' ? -1 : 1;
  for (let i = 0; i < a.length; i++) a[i] = (a[i] + sign*b[i]) / 2;
  return { first, count, start, planes: [a] };
}

export async function run(audio: PcmAudio, options: Options, signal: AbortSignal,
  progress: (value: number) => void): Promise<Result> {
  const { frames, hop, window } = layout(audio.sampleRate, audio.length, options);
  signal.throwIfAborted();
  const block = (first: number, batch: number) => inputBlock(audio, options, first,
    Math.min(batch, Math.max(1, Math.floor(131072/hop)), frames - first), hop, window);
  let worker: Worker;
  try {
    worker = new Worker(new URL('./analysis.worker.ts', import.meta.url), { type: 'module' });
    return await new Promise<Result>((resolve, reject) => {
      const abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
      let next = 0;
      worker.onmessage = ({ data }) => {
        if (data.result) { resolve(data.result); return; }
        if (data.error) { reject(new Error(data.error)); return; }
        try {
          progress(next / frames);
          if (next === frames) { worker.postMessage({ finish: true }); return; }
          const chunk = block(next, 96);
          next += chunk.count;
          worker.postMessage({ chunk }, chunk.planes.map(p => p.buffer));
        } catch (error) { reject(error); }
      };
      worker.onerror = worker.onmessageerror = () => reject(new Error('Analysis worker unavailable'));
      worker.postMessage({ options, rate: audio.sampleRate, length: audio.length });
    });
  } catch {
    signal.throwIfAborted();
    // Embedded browsers may disable module workers. Keep the same
    // algorithm, yielding after small groups of frames on the main thread.
  } finally { worker?.terminate(); }
  const { createAnalysis } = await import('./extract');
  const job = createAnalysis(audio.sampleRate, audio.length, options);
  for (let first = 0; first < frames;) {
    signal.throwIfAborted();
    const chunk = block(first, 12);
    job.push(chunk);
    first += chunk.count;
    progress(first / frames);
    await new Promise(resolve => setTimeout(resolve, 0));
  }
  return job.finish();
}
