import { ChannelStrategy, SelectionArea, useAppStore } from '../store';
import {
  applyGainEditToSTFT,
  buildAudioBufferFromSTFT,
  processAudioToSpectrogram,
} from './audioEngine';

export interface ApplyGainEditOptions {
  selections: SelectionArea[];
  gainDb: number;
  channelStrategy?: ChannelStrategy;
  preserveSelections?: boolean;
}

export async function applyGainEdit(options: ApplyGainEditOptions): Promise<boolean> {
  const { selections, gainDb, channelStrategy = 'all', preserveSelections = false } = options;
  const {
    audioHistory,
    currentHistoryIndex,
    pushAudioHistory,
    setIsProcessing,
    setProcessingWarning,
    clearSelections,
    isProcessing,
  } = useAppStore.getState();

  if (isProcessing) return false;
  if (currentHistoryIndex < 0 || selections.length === 0) return false;

  if (gainDb === 0) {
    return false;
  }

  const currentState = audioHistory[currentHistoryIndex];
  if (!currentState?.audioBuffer || !currentState.stftReal || !currentState.stftImag) {
    return false;
  }

  setIsProcessing(true);
  setProcessingWarning(null);

  try {
    await waitForNextPaint();

    const editResult = await applyGainEditWithEngine({
      stftReal: currentState.stftReal,
      stftImag: currentState.stftImag,
      selections,
      frames: currentState.frames,
      bins: currentState.bins,
      sampleRate: currentState.sampleRate || currentState.audioBuffer.sampleRate,
      gainDb,
      channelStrategy,
    });

    if (!editResult.hasMask) {
      clearSelections();
      return false;
    }

    const audioCtx = new AudioContext();
    const rebuilt = buildAudioBufferFromSTFT(
      audioCtx,
      editResult.stftReal,
      editResult.stftImag,
      currentState.duration || currentState.audioBuffer.duration,
      currentState.sampleRate || currentState.audioBuffer.sampleRate,
    );

    const newSpectrogram = await processAudioToSpectrogram(rebuilt.audioBuffer);
    const operation = {
      id: crypto.randomUUID(),
      type: 'gain' as const,
      createdAt: Date.now(),
      gainDb,
      selectionCount: selections.length,
      channelStrategy,
      dirtyFrameRange: editResult.dirtyFrameRange,
      dirtyBinRange: editResult.dirtyBinRange,
      clippedSamples: rebuilt.clippedSamples,
    };

    pushAudioHistory(
      {
        sourceFileName: currentState.sourceFileName,
        audioBuffer: rebuilt.audioBuffer,
        spectrogramUrl: newSpectrogram.imageUrl,
        spectrogramPixels: newSpectrogram.pixels,
        frames: newSpectrogram.frames,
        bins: newSpectrogram.bins,
        duration: newSpectrogram.duration,
        sampleRate: newSpectrogram.sampleRate,
        channels: newSpectrogram.channels,
        stftReal: newSpectrogram.stftReal,
        stftImag: newSpectrogram.stftImag,
        operation,
      },
      { preserveSelections },
    );

    if (rebuilt.clippedSamples > 0) {
      setProcessingWarning(
        `${rebuilt.clippedSamples.toLocaleString()} samples clipped during gain apply. Output was clamped; no automatic normalization was applied.`,
      );
    }

    return true;
  } catch (error) {
    console.error('Failed to apply gain:', error);
    setProcessingWarning('Gain apply failed. Please try a smaller selection or a lower gain value.');
    return false;
  } finally {
    setIsProcessing(false);
  }
}

interface EngineGainEditRequest {
  stftReal: Float32Array[][];
  stftImag: Float32Array[][];
  selections: SelectionArea[];
  frames: number;
  bins: number;
  sampleRate: number;
  gainDb: number;
  channelStrategy: ChannelStrategy;
}

async function applyGainEditWithEngine(request: EngineGainEditRequest) {
  // This is the TypeScript-side command wrapper for the durable WASM engine API.
  // Until the Rust crate lands in this repo, the shape is kept narrow and
  // WASM-compatible while delegating to the existing in-browser DSP path.
  return applyGainEditToSTFT(
    request.stftReal,
    request.stftImag,
    request.selections,
    request.frames,
    request.bins,
    request.gainDb,
    request.sampleRate,
    request.channelStrategy,
  );
}

function waitForNextPaint() {
  return new Promise<void>((resolve) => {
    requestAnimationFrame(() => {
      window.setTimeout(resolve, 0);
    });
  });
}
