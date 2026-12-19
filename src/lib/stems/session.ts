import { create } from 'zustand';
import { useAppStore } from '../../store';
import { PcmAudio } from '../dsp/pcm';
import { estimated, type Separation, type StemModel } from './mix';
import { joinSegment, segments } from './segments';

type Progress = { stage: string; fraction: number };
type Job = { source: PcmAudio; model: StemModel; cancel: () => void } & Progress;
const cache = new WeakMap<PcmAudio, Separation>();
const failures = new WeakMap<PcmAudio, string>();
export const useSeparation = create<{ job: Job | null; revision: number }>(() => ({ job: null, revision: 0 }));

export function separated(source: PcmAudio, model: StemModel) {
  const value = cache.get(source);
  return value?.model === model ? value : null;
}
// Unity and solo renders share immutable PCM with the source or with an
// extracted tab. Reuse its spectrum without keeping another large FFT cache.
export function knownSpectrum(buffer: PcmAudio) {
  const state = useAppStore.getState();
  const preview = state.monitor;
  if (preview?.kind === 'rendered' && preview.buffer === buffer && preview.spectrum) return preview.spectrum;
  const current = state.audioHistory[state.currentHistoryIndex];
  if (current?.audioBuffer === buffer) return current.spectrogram;
  for (const { parked } of state.recordings) {
    if (!parked) continue;
    const entry = parked.audioHistory[parked.currentHistoryIndex];
    if (entry.audioBuffer === buffer) return entry.spectrogram;
  }
}
export const separationError = (source: PcmAudio) => failures.get(source);
export function clearSeparation(source: PcmAudio) {
  cache.delete(source);
  failures.delete(source);
  useSeparation.setState((state) => ({ revision: state.revision + 1 }));
}

// The worker only owns a segment, never another entire copy of the source.
// The three planar outputs are shared directly by tabs and undo history.
export function separate(
  source: PcmAudio,
  model: StemModel,
  signal: AbortSignal,
  onProgress: (progress: Progress) => void,
) {
  return new Promise<Separation>((resolve, reject) => {
    signal.throwIfAborted();
    const { length, sampleRate: rate, numberOfChannels: count } = source;
    const jobs = segments(length, rate, model);
    const out = Array.from({ length: estimated.length * count }, () => new Float32Array(length));
    const canShare = self.crossOriginIsolated && typeof SharedArrayBuffer !== 'undefined';
    // Leave at least one core for the audio worklet and the editor.
    const threads = canShare ? Math.max(1, Math.min(3, (navigator.hardwareConcurrency || 2) - 1)) : 1;
    let worker: Worker, deadline: number;
    let index = 0;
    const stop = () => {
      clearTimeout(deadline);
      worker?.terminate();
      worker = null;
    };
    const finish = (error?: Error) => {
      stop();
      signal.removeEventListener('abort', abort);
      if (error) return reject(error);
      resolve({
        model,
        tracks: estimated.map((_, s) => PcmAudio.fromChannels(out.slice(s * count, (s + 1) * count), rate)),
      });
    };
    const abort = () => finish(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    function launch(n: number) {
      let preparing = false;
      const fail = (error: Error) => {
        // Some embedded browsers expose shared memory but block nested
        // workers. Retry once without threads, using the same cached bytes.
        if (n > 1 && preparing && !signal.aborted) {
          stop();
          onProgress({ stage: 'Retrying on one core', fraction: 0 });
          launch(1);
        } else finish(error);
      };
      try {
        const active = (worker = new Worker(new URL('./separate.worker.ts', import.meta.url), { type: 'module' }));
        active.onerror = active.onmessageerror = () => {
          if (worker === active) fail(Error('Separator unavailable. Try Fast mode or a shorter file.'));
        };
        active.onmessage = ({ data }) => {
          if (worker !== active) return;
          try {
            if (data.error) return fail(Error(data.error));
            if (data.stage) {
              if (data.stage === 'Preparing model' && n > 1 && !preparing) {
                preparing = true;
                deadline = window.setTimeout(() => {
                  if (worker === active) fail(Error('Could not start threaded inference.'));
                }, 20000);
              }
              return onProgress(data);
            }
            clearTimeout(deadline);
            preparing = false;
            if (data.samples) joinSegment(out, data.samples, jobs[index++]);
            if (index === jobs.length) return finish();
            const segment = jobs[index];
            const planes = source.planes.map((_, c) => source.read(c, segment.start, segment.end - segment.start));
            onProgress({
              stage: 'Separating · ' + (index + 1) + ' / ' + jobs.length,
              fraction: 0.1 + (0.9 * index) / jobs.length,
            });
            active.postMessage(
              { type: 'run', planes, segment },
              planes.map((x) => x.buffer),
            );
          } catch (e) {
            finish(e as Error);
          }
        };
        active.postMessage({ type: 'start', model, rate, threads: n });
      } catch (e) {
        finish(e as Error);
      }
    }
    launch(threads);
  });
}

function stillOpen(source: PcmAudio) {
  const s = useAppStore.getState();
  const owns = (d: Pick<typeof s, 'audioHistory' | 'currentHistoryIndex'>) =>
    d.audioHistory[d.currentHistoryIndex]?.audioBuffer === source;
  return owns(s) || s.recordings.some((r) => r.parked && owns(r.parked));
}

// Inference survives changing views and switching tracks. A source edit
// invalidates the job. It cannot attach to a stale or unrelated revision.
export async function startSeparation(source: PcmAudio, model: StemModel) {
  if (useSeparation.getState().job) return;
  clearSeparation(source);
  const controller = new AbortController();
  const update = (progress: Progress) =>
    useSeparation.setState({
      job: { source, model, cancel: () => controller.abort(), ...progress },
    });
  update({ stage: 'Loading model', fraction: 0 });
  const unsubscribe = useAppStore.subscribe((now, prev) => {
    if (
      (now.audioHistory !== prev.audioHistory ||
        now.currentHistoryIndex !== prev.currentHistoryIndex ||
        now.recordings !== prev.recordings) &&
      !stillOpen(source)
    )
      controller.abort();
  });
  try {
    const result = await separate(source, model, controller.signal, update);
    if (!controller.signal.aborted && stillOpen(source)) cache.set(source, result);
  } catch (e) {
    if (!controller.signal.aborted) {
      const msg = e instanceof Error ? e.message : '';
      failures.set(source, msg && msg.length < 180 ? msg : 'Separation failed. Try Fast mode or a shorter file.');
    }
  } finally {
    unsubscribe();
    useSeparation.setState((state) => ({ job: null, revision: state.revision + 1 }));
  }
}
