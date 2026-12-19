import { create } from 'zustand';
import { useAppStore } from '../../store';
import { PcmAudio } from '../dsp/pcm';
import type { Separation, StemModel } from './mix';
import type { Asset } from './download';
import { separate, type Progress } from './job';

type Job = { source: PcmAudio; model: StemModel; started: number; cancel: () => void } & Progress;
const cache = new WeakMap<PcmAudio, Separation>();
const failures = new WeakMap<PcmAudio, { model: StemModel; message: string }>();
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
export function separationError(source: PcmAudio, model: StemModel) {
  const failure = failures.get(source);
  return failure?.model === model ? failure.message : null;
}
export function clearSeparation(source: PcmAudio) {
  cache.delete(source);
  failures.delete(source);
  useSeparation.setState((state) => ({ revision: state.revision + 1 }));
}

function stillOpen(source: PcmAudio) {
  const s = useAppStore.getState();
  const owns = (d: Pick<typeof s, 'audioHistory' | 'currentHistoryIndex'>) =>
    d.audioHistory[d.currentHistoryIndex]?.audioBuffer === source;
  return owns(s) || s.recordings.some((r) => r.parked && owns(r.parked));
}

// Inference survives changing views and switching tracks. A source edit
// invalidates the job. It cannot attach to a stale or unrelated revision.
export async function startSeparation(source: PcmAudio, model: StemModel, files: Asset[]) {
  if (useSeparation.getState().job) return;
  clearSeparation(source);
  const controller = new AbortController();
  const started = performance.now();
  const update = (progress: Progress) =>
    useSeparation.setState({
      job: { source, model, started, cancel: () => controller.abort(), ...progress },
    });
  update({ stage: 'Checking saved files' });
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
    const result = await separate(source, model, files, controller.signal, update);
    if (!controller.signal.aborted && stillOpen(source)) cache.set(source, result);
  } catch (e) {
    if (!controller.signal.aborted) {
      const msg = e instanceof Error ? e.message : '';
      failures.set(source, {
        model,
        message: /memory|allocat|array buffer length/i.test(msg)
          ? 'This device ran out of memory. Close other recordings, use Lite or try a shorter file.'
          : msg && msg.length < 180
            ? msg
            : 'Separation failed. Try Lite or a shorter file.',
      });
    }
  } finally {
    unsubscribe();
    useSeparation.setState((state) => ({ job: null, revision: state.revision + 1 }));
  }
}
