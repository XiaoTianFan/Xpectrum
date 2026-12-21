import { processAudioToSpectrogram, type GrowingSpectrum } from '../audioEngine';
import type { PcmAudio } from '../dsp/pcm';
import type { AudioHistoryState } from '../../store';

export async function analyze(
  audio: PcmAudio,
  name: string,
  signal: AbortSignal,
  update: (n: number) => void,
  growing?: GrowingSpectrum,
): Promise<AudioHistoryState> {
  const analysis = await processAudioToSpectrogram(audio, { signal, update }, growing);
  signal.throwIfAborted();
  return {
    ...analysis,
    sourceFileName: name,
    sourceDepth: 32,
    operation: { id: crypto.randomUUID(), type: 'load', createdAt: Date.now() },
  };
}
