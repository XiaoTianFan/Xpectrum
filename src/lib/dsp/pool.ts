import { compileKernel, loadKernel } from './kernel';
import { BlockResult, JobFactory, processBlock } from './process';

let fallback: ReturnType<typeof loadKernel> | undefined;

class Lane {
  private worker?: Worker;
  private unavailable = false;
  private ready?: Promise<void>;
  private recycled?: Float32Array[];

  start() {
    if (this.worker || this.unavailable) return;
    try {
      this.worker = new Worker(new URL('./dsp.worker.ts', import.meta.url), { type: 'module' });
      this.worker.onerror = () => this.disable();
      this.ready = compileKernel().then(module => {
        this.worker?.postMessage({ module });
      }).catch(() => this.disable());
    } catch {
      this.disable();
    }
  }

  private disable() {
    this.worker?.terminate();
    this.worker = undefined;
    this.unavailable = true;
  }

  async run(makeJob: JobFactory): Promise<BlockResult | null> {
    this.start();
    await this.ready;
    const worker = this.worker;
    if (worker) {
      let processingError = false;
      try {
        return await new Promise<BlockResult | null>((resolve, reject) => {
          worker.onmessage = ({ data }) => {
            if (data.recycled) this.recycled = data.recycled;
            if (data.error) {
              processingError = true;
              reject(new Error(data.error));
            } else resolve(data.result);
          };
          worker.onerror = reject;
          worker.onmessageerror = reject;
          const job = makeJob(this.recycled);
          if (!job.gain) this.recycled = undefined;
          worker.postMessage(job, job.samples.map(s => s.buffer));
        });
      } catch {
        // A blocked worker, missing OffscreenCanvas, or failed asset request
        // must not lose an edit. Re-read the original immutable input.
        if (!processingError) this.disable();
      } finally {
        worker.onmessage = worker.onerror = worker.onmessageerror = null;
      }
    }
    fallback ??= loadKernel();
    await new Promise(resolve => setTimeout(resolve, 0));
    return processBlock(await fallback, makeJob());
  }
}

const lanes = Array.from({ length: Math.min(4, Math.max(1, (globalThis.navigator?.hardwareConcurrency ?? 2) - 1)) },
  () => new Lane());

export function warmUpDsp() {
  for (const lane of lanes) lane.start();
}

// The UI serializes document mutations. Also serialize independent callers so
// each worker has at most one outstanding request and no unbounded PCM queue.
let pending = Promise.resolve();

export function runJobs(jobs: JobFactory[]) {
  const results = new Array<BlockResult | null>(jobs.length);
  let next = 0;
  const work = pending.then(async () => {
    const tasks = lanes.slice(0, jobs.length).map(async lane => {
      while (next < jobs.length) {
        const i = next++;
        results[i] = await lane.run(jobs[i]);
      }
    });
    const done = await Promise.allSettled(tasks);
    for (const result of done) if (result.status === 'rejected') throw result.reason;
    return results.filter((r): r is BlockResult => !!r);
  });
  pending = work.then(() => {}, () => {});
  return work;
}
