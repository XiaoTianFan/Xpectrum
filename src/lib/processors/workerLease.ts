// One successful worker stays warm across nearby gestures. Never queue
// behind an obsolete synchronous DSP pass. Abort and failure retire the
// worker, so late progress or a partial result cannot enter a later job.
let idle: Worker;
let expiry: ReturnType<typeof setTimeout>;
function retire() {
  clearTimeout(expiry);
  idle?.terminate();
  idle = undefined;
}
export function takeProcessor() {
  const worker = idle ?? new Worker(new URL('./process.worker.ts', import.meta.url), { type: 'module' });
  idle = undefined;
  clearTimeout(expiry);
  return worker;
}
export function releaseProcessor(worker: Worker, reusable: boolean) {
  worker.onmessage = null;
  worker.onerror = worker.onmessageerror = null;
  if (!reusable) return worker.terminate();
  retire();
  idle = worker;
  expiry = setTimeout(retire, 15_000);
}
