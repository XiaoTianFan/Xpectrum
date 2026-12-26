import { useAppStore } from '../store';
import type { Name } from './catalog';

export const get = useAppStore.getState;
export class AgentError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'XpectrumError';
  }
}
export function check(value: unknown, message: string, code = 'INVALID_ARGUMENT'): asserts value {
  if (!value) throw new AgentError(code, message);
}
export function failure(error: unknown) {
  if (error instanceof AgentError) return { code: error.code, message: error.message, details: error.details };
  if (error instanceof Error && error.name === 'AbortError')
    return { code: 'CANCELLED', message: 'The operation was cancelled.' };
  return {
    code: 'PROCESSING_FAILED',
    message: error instanceof Error ? error.message : 'Could not complete this operation.',
  };
}

// The pairing lifetime outlasts a single RPC. Use it to release only
// this collaborator's held controls when the user disconnects.
export type Job = { connection?: AbortSignal; signal: AbortSignal; update: (fraction: number, phase?: string) => void };
export type Progress = { jobId: string; name: Name; progress: number; phase: string };
export type JobOptions = { connection?: AbortSignal; signal?: AbortSignal; onProgress?: (progress: Progress) => void };
type Running = { controller: AbortController; id: string; name: Name; progress: number; phase: string };
let running: Running | null = null;
export function status() {
  if (!running) return null;
  const { id, name, progress, phase, controller } = running;
  return { id, name, progress, phase, cancelling: controller.signal.aborted };
}
export function cancel(jobId: string) {
  check(running?.id === jobId, 'This job is no longer running.', 'NOT_FOUND');
  running.controller.abort();
  return { jobId, cancelling: true };
}

// One writer and one memory-intensive render at a time. State, discovery,
// resource reads and cancellation stay responsive throughout a render.
export async function runJob<T>(
  name: Name,
  { signal, onProgress, connection }: JobOptions,
  work: (job: Job) => Promise<T>,
) {
  check(
    !running && !get().isProcessing && !get().editorHistory.gesture,
    'Editor is busy. Read state and retry.',
    'BUSY',
  );
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.throwIfAborted();
  signal?.addEventListener('abort', abort, { once: true });
  const active: Running = { controller, id: crypto.randomUUID(), name, phase: name, progress: 0 };
  running = active;
  let sent = -1,
    time = -Infinity;
  const update: Job['update'] = (n, phase) => {
    if (running !== active || controller.signal.aborted) return;
    if (Number.isFinite(n)) active.progress = Math.min(1, Math.max(0, n));
    if (phase) active.phase = phase;
    if (!onProgress || active.progress <= sent) return;
    const now = performance.now();
    if (active.progress < 1 && now - time < 100) return;
    time = now;
    sent = active.progress;
    const status = { jobId: active.id, name, progress: sent, phase: active.phase };
    // A client disconnect or a throwing observer cannot change the edit.
    void Promise.resolve()
      .then(() => onProgress(status))
      .catch(() => {});
  };
  try {
    update(0);
    const result = await work({ signal: controller.signal, connection, update });
    update(1);
    return result;
  } catch (error) {
    controller.signal.throwIfAborted();
    throw error;
  } finally {
    signal?.removeEventListener('abort', abort);
    running = null;
  }
}

export async function lockEditor<T>(work: () => Promise<T>) {
  const s = get();
  check(!s.isProcessing, 'Editor is busy.', 'BUSY');
  s.setIsProcessing(true);
  try {
    return await work();
  } finally {
    s.setIsProcessing(false);
  }
}
