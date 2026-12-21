// One successful worker stays warm across nearby gestures. Never queue
// behind an obsolete synchronous DSP pass. Abort and failure retire the
// worker, so late progress or a partial result cannot enter a later job.
let idle: Worker;
let acoustic = false;
let expiry: ReturnType<typeof setTimeout>;
function retire() {
  clearTimeout(expiry);
  idle?.terminate();
  idle = undefined;
}
export function takeProcessor(hardware: boolean) {
  // Keep the measured profiles out of ordinary edits. Both worker
  // families share a single idle slot, including on small phones.
  if (idle && hardware !== acoustic) retire();
  const worker = idle ?? (hardware
    ? new Worker(new URL('../listening/acoustic.worker.ts', import.meta.url), { type: 'module' })
    : new Worker(new URL('./process.worker.ts', import.meta.url), { type: 'module' }));
  idle = undefined;
  clearTimeout(expiry);
  return worker;
}
export function releaseProcessor(worker: Worker, reusable: boolean, hardware: boolean) {
  worker.onmessage = null;
  worker.onerror = worker.onmessageerror = null;
  if (!reusable) return worker.terminate();
  retire();
  acoustic = hardware;
  idle = worker;
  expiry = setTimeout(retire, 15_000);
}
