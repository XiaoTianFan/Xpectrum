import { FingerprintJob, processFingerprint } from './fingerprint';
import { loadKernel } from './kernel';

self.onmessage = async (event: MessageEvent<{ job: FingerprintJob; module: WebAssembly.Module | null }>) => {
  try {
    const { job, module } = event.data;
    const result = await processFingerprint(await loadKernel(module), job);
    const transfer = result.edit?.samples.map(samples => samples.buffer as ArrayBuffer) ?? [];
    self.postMessage({ result }, { transfer });
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
