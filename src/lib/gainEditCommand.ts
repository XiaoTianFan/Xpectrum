import { type AudioHistoryState, ChannelStrategy, SelectionArea, useAppStore } from '../store';
import { editAudio } from './audioEngine';

export interface ApplyGainEditOptions {
  selections: SelectionArea[];
  gainDb: number;
  channelStrategy?: ChannelStrategy;
  preserveSelections?: boolean;
  inverted?: boolean;
}

export async function applyGainEdit(options: ApplyGainEditOptions): Promise<boolean> {
  const { selections, gainDb, channelStrategy = 'all', preserveSelections = false } = options;
  const store = useAppStore.getState();
  const current = store.audioHistory[store.currentHistoryIndex];
  if (store.isProcessing || !current || selections.length === 0 || gainDb === 0) return false;

  store.setIsProcessing(true);
  store.setProcessingWarning(null);
  try {
    const { hardness } = store;
    const audio = await gainRevision(current, selections, gainDb, hardness, channelStrategy, options.inverted);
    if (!audio) return false;
    store.pushAudioHistory(audio, { preserveSelections });

    return true;
  } catch (error) {
    console.error('Failed to apply gain:', error);
    store.setProcessingWarning('Gain apply failed. Please try a smaller selection or a lower gain value.');
    return false;
  } finally {
    store.setIsProcessing(false);
  }
}

export async function gainRevision(
  current: AudioHistoryState,
  selections: SelectionArea[],
  gainDb: number,
  hardness: number,
  channelStrategy: ChannelStrategy,
  inverted = false,
  progress?: import('./dsp/pool').JobProgress,
): Promise<AudioHistoryState | null> {
  const edit = await editAudio(
    current,
    { floating: true, selections, gainDb, hardness, channelStrategy, inverted },
    progress,
  );
  if (!edit) return null;
  const { audioBuffer, spectrogram, ...metadata } = edit;
  return {
    ...current,
    audioBuffer,
    spectrogram,
    operation: {
      id: crypto.randomUUID(),
      type: 'gain',
      createdAt: Date.now(),
      gainDb,
      hardness,
      channelStrategy,
      selectionCount: selections.length,
      ...metadata,
    },
  };
}
