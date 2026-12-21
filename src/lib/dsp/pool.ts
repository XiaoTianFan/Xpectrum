import { compileKernel, loadKernel, type Kernel } from './kernel';
import { BlockResult, JobFactory, processBlock } from './process';
import type { WorkerReply } from './dsp.worker';

let fallback: ReturnType<typeof loadKernel> | undefined;
let tail: Kernel | undefined;

// The last fraction of one recording page is cheaper than a worker
// round trip on a warm SIMD engine. Share the synchronous workspace with
// the pool fallback and never wait on compilation when stopping.
export function prepareTail() {
  if (fallback) return;
  fallback = loadKernel();
  void fallback.then(kernel => { if (kernel.mix) tail = kernel; }).catch(() => {});
}

class Lane {
  private worker?: Worker;
  private unavailable = false;
  private ready?: Promise<void>;
  private recycled?: Float32Array[];
  private waiting = new Map<number, (reply?: WorkerReply) => void>();

  start() {
    if (this.worker || this.unavailable) return;
    try {
      this.worker = new Worker(new URL('./dsp.worker.ts', import.meta.url), { type: 'module' });
      this.worker.onerror = this.worker.onmessageerror = () => this.disable();
      this.worker.onmessage = ({ data }: MessageEvent<WorkerReply>) => {
        this.waiting.get(data.id)?.(data);
        this.waiting.delete(data.id);
      };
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
    this.recycled = undefined;
    // A failed worker may have both an active and a queued block. Retry
    // both from immutable source pages, never from transferred samples.
    for (const retry of this.waiting.values()) retry();
    this.waiting.clear();
  }

  async run(id: number, makeJob: JobFactory): Promise<BlockResult | null> {
    this.start();
    await this.ready;
    const worker = this.worker;
    if (worker) {
      const request = makeJob(this.recycled);
      this.recycled = undefined;
      const job = request instanceof Promise ? await request : request;
      // Another outstanding job can retire this worker during a file read.
      if (this.worker !== worker) return processBlock(await (fallback ??= loadKernel()), job);
      try {
        const reply = await new Promise<WorkerReply | undefined>(resolve => {
          this.waiting.set(id, resolve);
          worker.postMessage({ id, ...job }, job.wave ? [job.wave.bytes.buffer] :
            job.samples.map(s => s.buffer).filter(b => b instanceof ArrayBuffer));
        });
        if (reply && !('error' in reply)) {
          if (reply.recycled) this.recycled = reply.recycled;
          return reply.result;
        }
      } catch {
        this.disable();
      }
    }
    // Retry unsupported operations (e.g. no OffscreenCanvas) on the page
    // without retiring a worker that still handles other jobs.
    fallback ??= loadKernel();
    await new Promise(resolve => setTimeout(resolve, 0));
    return processBlock(await fallback, await makeJob());
  }
}

const lanes = Array.from({ length: Math.min(4, Math.max(1, (globalThis.navigator?.hardwareConcurrency ?? 2) - 1)) },
  () => new Lane());

export function warmUpDsp() {
  for (const lane of lanes) lane.start();
}

// Serialize document operations. On longer jobs, queue one block ahead per
// worker so it can continue computing while the page handles the last reply.
let pending = Promise.resolve();

export interface JobProgress {
  signal: AbortSignal;
  update: (fraction: number) => void;
}

export async function finishAnalysis(jobs: JobFactory[], progress?: JobProgress) {
  if (!tail || jobs.length !== 1) return runJobs(jobs, progress);
  progress?.signal.throwIfAborted();
  const job = await jobs[0]();
  if (job.end - job.start > 32 || job.gain || job.band || job.wave) return runJobs([() => job], progress);
  progress?.signal.throwIfAborted();
  const result = processBlock(tail, job);
  progress?.update(1);
  return result ? [result] : [];
}

export function runJobs(jobs: JobFactory[], progress?: JobProgress) {
  const results = new Array<BlockResult | null>(jobs.length);
  let next = 0;
  let completed = 0;
  const work = pending.then(async () => {
    const active = jobs.length >= lanes.length * 2 ? lanes.concat(lanes) : lanes.slice(0, jobs.length);
    let failed = false;
    const tasks = active.map(async lane => {
      while (!failed && next < jobs.length) {
        if (progress?.signal.aborted) throw new DOMException('Cancelled', 'AbortError');
        const i = next++;
        try {
          results[i] = await lane.run(i, jobs[i]);
        } catch (error) {
          failed = true;
          throw error;
        }
        if (progress?.signal.aborted) throw new DOMException('Cancelled', 'AbortError');
        if (!failed) progress?.update(++completed / jobs.length);
      }
    });
    const done = await Promise.allSettled(tasks);
    for (const result of done) if (result.status === 'rejected') throw result.reason;
    if (progress?.signal.aborted) throw new DOMException('Cancelled', 'AbortError');
    return results.filter((r): r is BlockResult => !!r);
  });
  pending = work.then(() => {}, () => {});
  return work;
}
