import assert from 'node:assert/strict';
import { test } from 'node:test';
import { javascriptKernel, WINDOW_SIZE, HOP_SIZE } from './kernel';
import { runJobs } from './pool';
import { Job, processBlock } from './process';
import type { WorkerReply } from './dsp.worker';

test('worker queues are bounded, preserve order and recover both transferred blocks on failure', async t => {
  let crash = false;
  let posts = 0;
  const workers: TestWorker[] = [];
  class TestWorker {
    onmessage: (event: { data: WorkerReply }) => void;
    onerror: () => void;
    kernel = javascriptKernel();
    queue: (Job & { id: number })[] = [];
    maxDepth = 0;
    terminated = false;

    constructor() { workers.push(this); }
    terminate() { this.terminated = true; }
    postMessage(message: Job & { id: number }, transfer: ArrayBuffer[]) {
      if ('module' in message) return;
      posts++;
      this.queue.push(structuredClone(message, { transfer }));
      this.maxDepth = Math.max(this.maxDepth, this.queue.length);
      if (this.queue.length === 1) setImmediate(() => this.flush());
    }

    flush() {
      if (crash) {
        this.onerror();
        return;
      }
      // Deliberately complete the second request first. A recoverable error
      // only retries its own job and leaves the worker available for reuse.
      for (const job of this.queue.splice(0).reverse()) {
        const id = job.id;
        this.onmessage({ data: id === 0
          ? { id, error: 'Unsupported operation' }
          : { id, result: processBlock(this.kernel, job), recycled: job.samples } });
      }
    }
  }
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
  Object.defineProperty(globalThis, 'Worker', { configurable: true, value: TestWorker });
  t.after(() => {
    if (saved) Object.defineProperty(globalThis, 'Worker', saved);
    else Reflect.deleteProperty(globalThis, 'Worker');
  });

  const jobs = Array.from({ length: 16 }, (_, start) => () => ({
    start, end: start + 1, frames: 16, sampleRate: 48000, sampleCount: 15 * HOP_SIZE + WINDOW_SIZE,
    samples: [new Float32Array(WINDOW_SIZE).fill((start + 1) / 32)],
  }));
  const reference = javascriptKernel();
  const expected = jobs.map(make => processBlock(reference, make()));
  const [first, second] = await Promise.all([runJobs(jobs), runJobs(jobs.slice(0, 1))]);
  assert.deepEqual(first, expected);
  assert.deepEqual(second, expected.slice(0, 1));
  assert.equal(posts, jobs.length + 1);
  assert.ok(workers.length > 0);
  assert.ok(workers.every(worker => worker.maxDepth === 2 && !worker.terminated));

  crash = true;
  const before = posts;
  assert.deepEqual(await runJobs(jobs), expected);
  assert.equal(posts - before, workers.length * 2);
  assert.ok(workers.every(worker => worker.terminated));
});
