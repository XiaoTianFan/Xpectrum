import { useAppStore } from '../../store';
import { processAudioToSpectrogram } from '../audioEngine';
import type { ImportedRecording } from '../recordings';
import { parts, renderMix, type StemMix } from './mix';
import { knownSpectrum, separated } from './session';

// Stage all analyses first. Cancellation, a changed source or a failed
// spectrum cannot leave half a set of tabs or overwrite the source mix.
export async function openStemTabs(
  mix: StemMix,
  selected: number[],
  postGain: boolean,
  signal: AbortSignal,
  progress: (value: number) => void,
  requirePanel = true,
) {
  const state = useAppStore.getState();
  const source = state.audioHistory[state.currentHistoryIndex];
  if (!source || state.isProcessing || !selected.length) return;
  const data = separated(source.audioBuffer, mix.model);
  if (!data) throw Error('Separate this version of the recording first.');
  const name = (source.sourceFileName || 'Recording').replace(/\.[^.]+$/, '');
  const staged: ImportedRecording[] = [];
  state.setIsProcessing(true);
  try {
    for (const stem of selected) {
      const gains = parts.map((_, i) => (i === stem ? (postGain ? 10 ** (mix.gains[i] / 20) : 1) : 0));
      const { buffer, overs } = await renderMix(source.audioBuffer, data, gains, signal, (v) =>
        progress((staged.length + 0.2 * v) / selected.length),
      );
      const spectrum = knownSpectrum(buffer);
      const analysis = spectrum
        ? {
            audioBuffer: buffer,
            spectrogram: spectrum,
            frames: spectrum.frames,
            channels: buffer.numberOfChannels,
            bins: source.bins,
            duration: buffer.duration,
            sampleRate: buffer.sampleRate,
          }
        : await processAudioToSpectrogram(buffer, {
            signal,
            update: (v) => progress((staged.length + 0.2 + 0.8 * v) / selected.length),
          });
      staged.push({
        audio: {
          ...analysis,
          sourceFileName: name + ' – ' + parts[stem] + '.wav',
          sourceDepth: 32,
          operation: { type: 'stems', id: crypto.randomUUID(), createdAt: Date.now(), clippedSamples: overs },
        },
      });
    }
    signal.throwIfAborted();
    const now = useAppStore.getState();
    if (
      state.documentId !== now.documentId ||
      source !== now.audioHistory[now.currentHistoryIndex] ||
      (requirePanel && (now.processorPanel !== 'stems' || now.trackTools.stems !== mix))
    )
      throw Error('The recording changed. Try again.');
    state.openFiles(staged);
    // Everything was extracted on this timeline, so keep the playhead.
    useAppStore.setState({ playheadProgress: now.playheadProgress, spectrogramView: now.spectrogramView });
  } finally {
    state.setIsProcessing(false);
  }
}
