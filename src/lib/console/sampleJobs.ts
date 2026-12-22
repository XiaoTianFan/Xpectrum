import type { SampleSource } from './sampler';
import { prepareLevels } from './sampleData';
import type { SampleAnalysis } from './sampleAnalysis';
import type { SampleTask } from './sampler.worker';

export function sampleJob<T extends SampleTask>(
  task: T,
  signal: AbortSignal,
): Promise<T extends { kind: 'levels' } ? Float32Array[][] : SampleAnalysis> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL('./sampler.worker.ts', import.meta.url), { type: 'module' });
    const close = () => {
      w.terminate();
      signal.removeEventListener('abort', abort);
    };
    const abort = () => {
      close();
      reject(signal.reason);
    };
    signal.addEventListener('abort', abort, { once: true });
    w.onerror = (e) => {
      e.preventDefault();
      close();
      reject(new Error(e.message || 'Sample analysis failed.'));
    };
    w.onmessage = (e) => {
      close();
      if (e.data.error) reject(new Error(e.data.error));
      else resolve(e.data.value);
    };
    try {
      w.postMessage(task);
    } catch (e) {
      close();
      reject(e);
    }
  });
}
export async function finishSample(
  info: SampleSource,
  planes: Float32Array[],
  signal: AbortSignal,
): Promise<SampleSource> {
  signal.throwIfAborted();
  const levels =
    info.frames > 160000 && globalThis.Worker
      ? await sampleJob({ kind: 'levels', planes }, signal)
      : prepareLevels(planes);
  return { ...info, planes, levels };
}
