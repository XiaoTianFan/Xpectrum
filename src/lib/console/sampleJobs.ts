import type { assemble, BuildRequest } from './sampleAssembly';
import { factorySample, hasFactorySample, type FactorySample } from './sampleBank';
import type { SampleSource } from './sampler';
import { prepareLevels } from './sampleData';
import type { SampleAnalysis, inspectTuning } from './sampleAnalysis';
import type { SampleTask } from './sampler.worker';

export function sampleJob<T extends SampleTask>(
  task: T,
  signal: AbortSignal,
): Promise<
  T extends BuildRequest
    ? ReturnType<typeof assemble>
    : T extends { kind: 'levels' }
      ? Float32Array[][]
      : T extends { kind: 'roots' }
        ? ReturnType<typeof inspectTuning>
        : T extends { kind: 'sound' }
          ? SampleSource
          : SampleAnalysis
> {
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
      if (task.kind === 'assemble') {
        // Only assembly pieces are private, disposable buffers. Analysis,
        // undo and other instruments can still own every other input.
        const transfer = task.pieces
          .flatMap((p) => p.planes.map((c) => c.buffer))
          .filter((b) => b instanceof ArrayBuffer);
        w.postMessage(task, Array.from(new Set(transfer)));
      } else w.postMessage(task);
    } catch (e) {
      close();
      reject(e);
    }
  });
}
// Oscillators and anti-alias filter banks are built once per sound in
// the same cancellable worker as the sample analysis. On a restricted
// host the small original instruments can still be prepared locally.
export async function loadSound(which: FactorySample, signal: AbortSignal) {
  signal.throwIfAborted();
  if (!hasFactorySample(which) && globalThis.Worker) {
    try {
      const sample = await sampleJob({ kind: 'sound', which }, signal);
      signal.throwIfAborted();
      return factorySample(which, sample);
    } catch {
      signal.throwIfAborted();
    }
  }
  return factorySample(which);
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
