import { ChannelStrategy, SelectionArea, useAppStore } from '../store';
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
    const edit = await editAudio(current, { selections, gainDb, hardness, channelStrategy, inverted: options.inverted });
    if (!edit) {
      store.clearSelections();
      return false;
    }

    const { audioBuffer, spectrogram, ...metadata } = edit;
    store.pushAudioHistory({
      ...current, audioBuffer, spectrogram,
      operation: {
        id: crypto.randomUUID(), type: 'gain', createdAt: Date.now(),
        gainDb, hardness, channelStrategy, selectionCount: selections.length, ...metadata,
      },
    }, { preserveSelections });

    if (edit.clippedSamples > 0) {
      store.setProcessingWarning(
        `${edit.clippedSamples.toLocaleString()} samples clipped during gain apply. Output was clamped; no automatic normalization was applied.`,
      );
    }
    return true;
  } catch (error) {
    console.error('Failed to apply gain:', error);
    store.setProcessingWarning('Gain apply failed. Please try a smaller selection or a lower gain value.');
    return false;
  } finally {
    store.setIsProcessing(false);
  }
}
