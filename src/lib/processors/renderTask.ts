import type { JobProgress } from '../dsp/pool';

// A preview and Apply can request the same work within one React update.
// Each listener owns its cancellation. A different revision or parameter
// object must never inherit a running job's samples, progress or errors.
export function shareRender<Source extends object, Settings, Result extends object>(
  matches: (a: Settings, b: Settings) => boolean,
  compute: (source: Source, settings: Settings, job: JobProgress) => Promise<Result>,
  remember = true,
) {
  type Request = {
    settings: Settings;
    controller: AbortController;
    listeners: Set<JobProgress>;
    progress: number;
    pending?: Promise<Result>;
    result?: WeakRef<Result>;
  };
  const current = new WeakMap<Source, Request>();

  function start(source: Source, settings: Settings): Request {
    const controller = new AbortController();
    const job: Request = { controller, settings, listeners: new Set(), progress: 0 };
    current.set(source, job);
    const remove = () => {
      if (current.get(source) === job) current.delete(source);
    };
    // Defer until the listener is installed. A cancelled UI update can
    // then skip copying the entire recording into a worker.
    job.pending = Promise.resolve().then(() => {
      if (!job.listeners.size) controller.abort();
      controller.signal.throwIfAborted();
      return compute(source, settings, {
        signal: controller.signal,
        update(fraction) {
          job.progress = fraction;
          for (const listener of job.listeners) listener.update(fraction);
        },
      });
    });
    job.pending.then((result) => {
      job.pending = undefined;
      // In particular the low-latency EQ plays live and doesn't hold the
      // offline render in the monitor. Never pin a second full recording.
      if (remember && typeof WeakRef !== 'undefined') job.result = new WeakRef(result);
      else remove();
    }, remove);
    return job;
  }

  return async (source: Source, settings: Settings, listener: JobProgress): Promise<Result> => {
    const { signal } = listener;
    signal.throwIfAborted();
    let job = current.get(source);
    if (job && !job.controller.signal.aborted && matches(job.settings, settings)) {
      const ready = job.result?.deref();
      if (ready) return ready;
    } else job = undefined;
    if (!job?.pending) job = start(source, settings);
    if (job.progress) listener.update(job.progress);
    signal.throwIfAborted();
    const pending = job.pending;
    return new Promise<Result>((resolve, reject) => {
      // Give a same-turn handoff from Preview to Apply time to subscribe.
      const abort = () => {
        job.listeners.delete(listener);
        reject(signal.reason);
        queueMicrotask(() => {
          if (job.pending && !job.listeners.size) job.controller.abort();
        });
      };
      job.listeners.add(listener);
      signal.addEventListener('abort', abort, { once: true });
      const cleanup = () => {
        job.listeners.delete(listener);
        signal.removeEventListener('abort', abort);
      };
      pending.then(
        (result) => {
          cleanup();
          resolve(result);
        },
        (error) => {
          cleanup();
          reject(error);
        },
      );
    });
  };
}
