import { loadKernel } from './kernel';
import { Job, processBlock } from './process';

let kernel: ReturnType<typeof loadKernel>;

self.onmessage = async (event: MessageEvent<Job | { module: WebAssembly.Module | null }>) => {
  if ('module' in event.data) {
    kernel = loadKernel(event.data.module);
    return;
  }
  try {
    const result = processBlock(await kernel, event.data);
    const buffers = result
      ? [result.levels.buffer, result.peaks.buffer, ...(result.patch?.samples.flatMap(s => s ? [s.buffer] : []) ?? [])]
      : [];
    const recycled = event.data.gain ? undefined : event.data.samples;
    if (recycled) buffers.push(...recycled.map(s => s.buffer));
    self.postMessage({ result, recycled }, { transfer: buffers as ArrayBuffer[] });
  } catch (error) {
    self.postMessage({ error: String(error) });
  }
};
