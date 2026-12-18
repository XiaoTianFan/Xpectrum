import { useAppStore } from '../../store';
import { processAudioToSpectrogram } from '../audioEngine';
import { PcmAudio } from '../dsp/pcm';
import type { Effect, Rendered } from './model';

async function process(audio: PcmAudio, effect: Effect, signal: AbortSignal, progress: (n: number) => void) {
  const worker = new Worker(new URL('./process.worker.ts', import.meta.url), { type: 'module' });
  try {
    return await new Promise<Rendered>((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      worker.onerror = worker.onmessageerror = () => reject(new Error('Audio processor unavailable. Try a shorter recording or reload the app.'));
      worker.onmessage = ({ data }) => {
        if (data.progress !== undefined) return progress(data.progress);
        if (data.error) return reject(new Error(data.error));
        const buffer = PcmAudio.fromChannels(data.planes, audio.sampleRate, audio.sourcePeaks);
        resolve({ kind: 'rendered', buffer, effect, report: data.report, peak: data.peak, listen: false });
      };
      // Transfer a single owned copy. DSP works in place and returns the same
      // storage to the editor. Undo always references intact source pages.
      const planes = audio.planes.map((_, c) => audio.read(c));
      worker.postMessage({ planes, rate: audio.sampleRate, effect }, planes.map(p => p.buffer));
    });
  } finally { worker.terminate(); }
}

export async function renderEffect(effect: Effect, apply: boolean, signal: AbortSignal, progress: (n: number) => void) {
  const state = useAppStore.getState();
  const source = state.audioHistory[state.currentHistoryIndex];
  if (!source || state.isProcessing) return;
  state.setIsProcessing(true);
  state.setProcessingWarning(null);
  const check = () => {
    signal.throwIfAborted();
    const now = useAppStore.getState();
    if (now.documentId !== state.documentId || now.audioHistory[now.currentHistoryIndex] !== source) {
      throw Error('The active recording changed. Try again.');
    }
  };
  try {
    const result = state.monitor?.kind === 'rendered' && state.monitor.effect === effect ? state.monitor :
      await process(source.audioBuffer, effect, signal, n => progress(n * (apply ? .75 : 1)));
    check();
    if (!apply) {
      state.setMonitor(result);
      return;
    }
    progress(.75);
    const analysis = await processAudioToSpectrogram(result.buffer, { signal, update: n => progress(.75 + .25*n) });
    check();
    state.pushAudioHistory({ ...source, ...analysis,
      operation: { type: effect.kind, id: crypto.randomUUID(), createdAt: Date.now(), effect, report: result.report },
    }, { preserveSelections: true });
    if (result.peak > 1) state.setProcessingWarning('Peaks exceed 0 dBFS. Float samples are preserved. Lower the level before fixed-point export.');
  } finally { state.setIsProcessing(false); }
}
