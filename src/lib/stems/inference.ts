import { InferenceSession, Tensor } from 'onnxruntime-web/wasm';
import type { StemModel } from './mix';
import type { Infer } from './network';
import { BINS } from './segments';

// The four UMX graphs produce separate magnitude estimates. SCNet predicts
// all four complex spectra at once. Keep the exact IO contract in one place
// so the offline validation harness uses the same runtime as the browser.
export async function createInference(
  model: StemModel,
  graphs: Uint8Array[],
  progress: (fraction: number) => void,
): Promise<Infer> {
  const fast = model === 'umx';
  const sessions: InferenceSession[] = [];
  for (const graph of graphs) {
    sessions.push(await InferenceSession.create(graph, { executionProviders: ['wasm'], enableCpuMemArena: false }));
    progress(sessions.length / graphs.length);
  }
  return async (values, frames) => {
    const input = new Tensor('float32', values, [1, fast ? 2 : 4, BINS, frames]);
    const predictions: Float32Array[] = [];
    for (const session of sessions) {
      const res = await session.run({ [session.inputNames[0]]: input });
      const prediction = res[session.outputNames[0]];
      if (prediction.type !== 'float32' || prediction.size !== (fast ? 2 : 16) * BINS * frames)
        throw Error('Unexpected output from the separation model.');
      predictions.push(prediction.data as Float32Array);
    }
    return predictions;
  };
}
