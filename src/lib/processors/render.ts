import { useAppStore } from '../../store';
import { processAudioToSpectrogram } from '../audioEngine';
import { PcmAudio } from '../dsp/pcm';
import { selectionSpans } from '../dsp/playbackLoop';
import { joinWarps } from './warp';
import type { Effect, Rendered } from './model';

export async function processEffect(
  audio: PcmAudio,
  effect: Effect,
  signal: AbortSignal,
  progress: (n: number) => void,
) {
  const worker = new Worker(new URL('./process.worker.ts', import.meta.url), { type: 'module' });
  try {
    return await new Promise<Rendered>((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      worker.onerror = worker.onmessageerror = () =>
        reject(new Error('Audio processor unavailable. Try a shorter recording or reload the app.'));
      worker.onmessage = ({ data }) => {
        if (data.progress !== undefined) return progress(data.progress);
        if (data.error) return reject(new Error(data.error));
        const buffer = PcmAudio.fromChannels(data.planes, audio.sampleRate, data.map ? undefined : audio.sourcePeaks);
        resolve({
          kind: 'rendered',
          buffer,
          effect,
          report: data.report,
          map: data.map,
          note: data.note,
          peak: data.peak,
          overs: data.overs,
          trace: data.trace,
          listen: false,
        });
      };
      // Transfer one owned copy. A duration edit can return new planes,
      // while undo always references the intact source pages.
      const planes = audio.planes.map((_, c) => audio.read(c));
      const { selections, selectionInverted: inverted } = useAppStore.getState();
      const span =
        effect.kind === 'stretch' && effect.range >= 0
          ? selections.length && selectionSpans(selections, audio.length)[effect.range]
          : { start: 0, end: audio.length };
      if (!span) throw Error('Choose a time range to stretch.');
      worker.postMessage(
        { planes, rate: audio.sampleRate, effect, region: { selections, inverted }, span },
        planes.map((p) => p.buffer),
      );
    });
  } finally {
    worker.terminate();
  }
}

export async function applyEffect(effect: Effect, signal: AbortSignal, progress: (n: number) => void) {
  const state = useAppStore.getState();
  const source = state.audioHistory[state.currentHistoryIndex];
  if (!source || state.isProcessing) return;
  state.setIsProcessing(true);
  state.setProcessingWarning(null);
  const check = () => {
    signal.throwIfAborted();
    const now = useAppStore.getState();
    if (
      now.documentId !== state.documentId ||
      now.audioHistory[now.currentHistoryIndex] !== source ||
      now.trackTools[effect.kind] !== effect ||
      now.processorPanel !== state.processorPanel ||
      ((effect.kind === 'repair' || effect.kind === 'stretch' || effect.kind === 'fade') &&
        (now.selections !== state.selections || now.selectionInverted !== state.selectionInverted))
    ) {
      throw Error('The active recording changed. Try again.');
    }
  };
  try {
    const result =
      state.monitor?.kind === 'rendered' && !state.monitor.buffer.streaming && state.monitor.effect === effect
        ? state.monitor
        : await processEffect(source.audioBuffer, effect, signal, (n) => progress(n * 0.75));
    check();
    progress(0.75);
    const { buffer, spectrum } = result;
    const analysis = spectrum
      ? {
          audioBuffer: buffer,
          duration: buffer.duration,
          spectrogram: spectrum,
          frames: spectrum.frames,
          channels: buffer.numberOfChannels,
        }
      : await processAudioToSpectrogram(buffer, {
          signal,
          update: (n) => progress(0.75 + 0.25 * n),
        });
    check();
    state.pushAudioHistory(
      {
        ...source,
        ...analysis,
        timeMap: result.map ? joinWarps(source.timeMap, result.map) : source.timeMap,
        operation: {
          type: effect.kind,
          id: crypto.randomUUID(),
          createdAt: Date.now(),
          effect,
          report: result.report,
          clippedSamples: result.overs,
        },
      },
      { preserveSelections: true, warp: result.map },
    );
  } finally {
    state.setIsProcessing(false);
  }
}
