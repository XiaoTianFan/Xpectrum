import { cachedStretch, compileStretch } from '../dsp/stretch';
import { compileKernel } from '../dsp/kernel';
import { sourceChannels } from '../importAudio';
import { amplitudes, renderMix } from '../stems/mix';
import { knownSpectrum, separated } from '../stems/session';
import { useAppStore } from '../../store';
import { processAudioToSpectrogram } from '../audioEngine';
import { PcmAudio } from '../dsp/pcm';
import { joinWarps } from './warp';
import type { Effect, Rendered } from './model';

// Auto-learning depends only on the immutable source revision.
const peaks = new WeakMap<PcmAudio, { sample?: number; truePeak?: number }>();
const prints = new WeakMap<PcmAudio, Float64Array[]>();
const observers = new Set<() => void>();
export function onProfile(notify: () => void) {
  observers.add(notify);
  return () => {
    observers.delete(notify);
  };
}
export function learnedProfile(audio: PcmAudio) {
  return prints.get(audio);
}

export async function processEffect(
  audio: PcmAudio,
  effect: Effect,
  signal: AbortSignal,
  progress: (n: number) => void,
): Promise<Rendered> {
  if (effect.kind === 'stems') {
    const data = separated(audio, effect.model);
    if (!data) throw Error('Separate this version of the recording first.');
    const mix = await renderMix(audio, data, amplitudes(effect), signal, progress);
    return { kind: 'rendered', effect, listen: false, spectrum: knownSpectrum(mix.buffer), ...mix };
  }
  const decode = effect.kind === 'phase' && effect.source !== false && sourceChannels(audio);
  const source = decode ? await decode({ signal, update: (p) => progress(0.2 * p) }) : audio;
  signal.throwIfAborted();
  if (
    source.length !== audio.length ||
    source.sampleRate !== audio.sampleRate ||
    (decode && source.numberOfChannels !== audio.sourcePeaks?.channels)
  )
    throw Error('Source channels changed. Reopen the file or rotate the stereo mix.');
  const mode = effect.kind === 'normalize' && effect.truePeak ? 'truePeak' : 'sample';
  const needsFFT =
    ['repair', 'denoise', 'dereverb'].includes(effect.kind) ||
    (effect.kind === 'coloration' && effect.formant.on && !!effect.formant.shift);
  const needsStretch = effect.kind === 'pitch' || (effect.kind === 'stretch' && effect.preserve && effect.algorithm === 'music');
  const kernel = needsFFT
    ? await compileKernel()
    : needsStretch
      ? await compileStretch()
      : effect.kind === 'stretch' && effect.preserve
        ? await cachedStretch()
        : undefined;
  signal.throwIfAborted();
  const worker = new Worker(new URL('./process.worker.ts', import.meta.url), { type: 'module' });
  try {
    return await new Promise<Rendered>((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      worker.onerror = worker.onmessageerror = () =>
        reject(new Error('Audio processor unavailable. Try a shorter recording or reload the app.'));
      worker.onmessage = ({ data }) => {
        if (data.progress !== undefined) return progress(decode ? 0.2 + 0.8 * data.progress : data.progress);
        if (data.error) return reject(new Error(data.error));
        if (data.print) {
          prints.set(audio, data.print);
          observers.forEach((fn) => fn());
          return;
        }
        if (data.measured !== undefined) peaks.set(audio, { ...peaks.get(audio), [mode]: data.measured });
        const buffer = PcmAudio.fromChannels(data.planes, audio.sampleRate, data.map ? undefined : audio.sourcePeaks);
        resolve({
          kind: 'rendered',
          buffer,
          effect,
          angles: data.angles,
          report: data.report,
          map: data.map,
          note: data.note,
          peak: data.peak,
          overs: data.overs,
          trace: data.trace,
          hum: data.hum,
          noise: data.noise,
          listen: false,
        });
      };
      // Transfer one owned copy. A duration edit can return new planes,
      // while undo always references the intact source pages.
      const planes = source.planes.map((_, c) => source.read(c));
      const { selections, selectionInverted: inverted } = useAppStore.getState();
      const span = { start: 0, end: audio.length };
      const print = effect.kind === 'denoise' && !effect.profile && prints.get(audio);
      const settings = print ? { ...effect, profile: { seconds: 0, power: print } } : effect;
      worker.postMessage(
        {
          planes,
          kernel,
          rate: audio.sampleRate,
          effect: settings,
          measured: peaks.get(audio)?.[mode],
          region: { selections, inverted },
          span,
        },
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
      ((effect.kind === 'repair' || effect.kind === 'fade') &&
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
