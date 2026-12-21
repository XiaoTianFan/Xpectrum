import { loadKernel } from './kernel';
import { BlockResult, Job, processBlock } from './process';

export type WorkerReply = {
  id: number;
  result: BlockResult | null;
  recycled?: Float32Array[];
} | { id: number; error: string };

let kernel: ReturnType<typeof loadKernel>;

self.onmessage = async (event: MessageEvent<(Job & { id: number }) | { module: WebAssembly.Module | null }>) => {
  if ('module' in event.data) {
    kernel = loadKernel(event.data.module);
    return;
  }
  const { id } = event.data;
  try {
    const result = processBlock(await kernel, event.data);
    const buffers = result
      ? [result.levels.buffer, result.peaks.buffer,
        ...(result.decoded?.map(s => s.buffer) ?? []),
        ...(result.patch?.samples.flatMap(s => s ? [s.buffer] : []) ?? [])]
      : [];
    const recycled = event.data.gain || event.data.wave ? undefined : event.data.samples;
    if (recycled) buffers.push(...recycled.map(s => s.buffer));
    self.postMessage({ id, result, recycled } satisfies WorkerReply, { transfer: buffers as ArrayBuffer[] });
  } catch (error) {
    self.postMessage({ id, error: String(error) } satisfies WorkerReply);
  }
};
