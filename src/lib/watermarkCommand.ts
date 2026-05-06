import { useAppStore } from '../store';
import {
  buildAudioBufferFromSTFT,
  processAudioToSpectrogram,
} from './audioEngine';
import {
  configFromDetectorToken,
  createDetectorToken,
  detectWatermarkInSTFT,
  embedWatermarkInSTFT,
  getWatermarkCapacity,
} from './watermarkEngine';

export async function embedFingerprintWatermark(): Promise<boolean> {
  const {
    audioHistory,
    currentHistoryIndex,
    fingerprint,
    pushAudioHistory,
    setDetectionResult,
    setFingerprintDetectorToken,
    setIsProcessing,
    setProcessingWarning,
    isProcessing,
  } = useAppStore.getState();

  if (isProcessing) return false;
  if (currentHistoryIndex < 0) {
    setProcessingWarning('Load an audio file before embedding a fingerprint.');
    return false;
  }

  const currentState = audioHistory[currentHistoryIndex];
  if (!currentState?.audioBuffer || !currentState.stftReal || !currentState.stftImag) {
    setProcessingWarning('The current audio is not ready for watermark embedding.');
    return false;
  }

  setIsProcessing(true);
  setProcessingWarning(null);
  setDetectionResult(null);

  try {
    await waitForNextPaint();

    const embedConfig = { ...fingerprint, redundancy: Math.max(8, fingerprint.redundancy) };
    const capacity = getWatermarkCapacity(
      embedConfig,
      currentState.frames,
      currentState.bins,
      currentState.sampleRate || currentState.audioBuffer.sampleRate,
    );
    if (!capacity.ok) {
      setProcessingWarning(capacity.error || 'This audio is too short for the selected watermark settings.');
      return false;
    }

    const detectorToken = createDetectorToken(embedConfig);
    const editResult = await embedWatermarkInSTFT({
      stftReal: currentState.stftReal,
      stftImag: currentState.stftImag,
      frames: currentState.frames,
      bins: currentState.bins,
      sampleRate: currentState.sampleRate || currentState.audioBuffer.sampleRate,
      config: embedConfig,
    });

    const audioCtx = new AudioContext();
    const rebuilt = buildAudioBufferFromSTFT(
      audioCtx,
      editResult.stftReal,
      editResult.stftImag,
      currentState.duration || currentState.audioBuffer.duration,
      currentState.sampleRate || currentState.audioBuffer.sampleRate,
    );
    await audioCtx.close();

    const newSpectrogram = await processAudioToSpectrogram(rebuilt.audioBuffer);
    const verification = await detectWatermarkInSTFT({
      stftReal: newSpectrogram.stftReal,
      stftImag: newSpectrogram.stftImag,
      frames: newSpectrogram.frames,
      bins: newSpectrogram.bins,
      sampleRate: newSpectrogram.sampleRate,
      config: configFromDetectorToken(embedConfig, detectorToken),
    });

    if (verification.status !== 'detected' && verification.status !== 'weak') {
      setDetectionResult(verification);
      setProcessingWarning(
        'Watermark embedding did not survive audio rebuild verification. Increase strength or use a longer, denser audio file.',
      );
      return false;
    }

    pushAudioHistory({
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
      operation: {
        id: crypto.randomUUID(),
        type: 'watermark-embed',
        createdAt: Date.now(),
        watermarkPayload: embedConfig.payload,
        watermarkStrength: embedConfig.strength,
        watermarkFrequencyBand: {
          minHz: embedConfig.minFrequency,
          maxHz: embedConfig.maxFrequency,
        },
        watermarkRedundancy: embedConfig.redundancy,
        dirtyFrameRange: editResult.dirtyFrameRange,
        dirtyBinRange: editResult.dirtyBinRange,
        clippedSamples: rebuilt.clippedSamples,
      },
    });

    setFingerprintDetectorToken(detectorToken);
    setDetectionResult({
      status: 'embedded',
      payload: verification.payload,
      confidence: verification.confidence,
      bitErrorRate: verification.bitErrorRate,
      validAuth: true,
      detectedBits: verification.detectedBits,
      totalBits: verification.totalBits,
      message: `Embedded and verified ${editResult.carriersUsed.toLocaleString()} keyed carrier pairs. Use the detector token for future detection.`,
    });

    if (rebuilt.clippedSamples > 0) {
      setProcessingWarning(
        `${rebuilt.clippedSamples.toLocaleString()} samples clipped during watermark embedding. Output was clamped; no automatic normalization was applied.`,
      );
    }

    return true;
  } catch (error) {
    console.error('Failed to embed watermark:', error);
    setProcessingWarning(error instanceof Error ? error.message : 'Watermark embedding failed.');
    return false;
  } finally {
    setIsProcessing(false);
  }
}

export async function detectFingerprintWatermark(): Promise<boolean> {
  const {
    audioHistory,
    currentHistoryIndex,
    fingerprint,
    setDetectionResult,
    setIsProcessing,
    setProcessingWarning,
    isProcessing,
  } = useAppStore.getState();

  if (isProcessing) return false;
  if (currentHistoryIndex < 0) {
    setProcessingWarning('Load an audio file before detecting a fingerprint.');
    return false;
  }

  const currentState = audioHistory[currentHistoryIndex];
  if (!currentState?.stftReal || !currentState.stftImag) {
    setProcessingWarning('The current audio is not ready for watermark detection.');
    return false;
  }

  setIsProcessing(true);
  setProcessingWarning(null);
  setDetectionResult(null);

  try {
    await waitForNextPaint();
    const detectConfig = configFromDetectorToken(fingerprint, fingerprint.detectorToken);
    const result = await detectWatermarkInSTFT({
      stftReal: currentState.stftReal,
      stftImag: currentState.stftImag,
      frames: currentState.frames,
      bins: currentState.bins,
      sampleRate: currentState.sampleRate || currentState.audioBuffer?.sampleRate || 44100,
      config: detectConfig,
    });

    setDetectionResult(result);
    return result.status === 'detected' || result.status === 'weak';
  } catch (error) {
    console.error('Failed to detect watermark:', error);
    setProcessingWarning(error instanceof Error ? error.message : 'Watermark detection failed.');
    return false;
  } finally {
    setIsProcessing(false);
  }
}

function waitForNextPaint() {
  return new Promise<void>((resolve) => {
    requestAnimationFrame(() => {
      window.setTimeout(resolve, 0);
    });
  });
}
