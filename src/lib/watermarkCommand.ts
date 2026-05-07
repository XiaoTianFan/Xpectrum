import { useAppStore } from '../store';
import {
  buildAudioBufferFromSTFT,
  processAudioToSpectrogram,
} from './audioEngine';
import {
  configFromPublicDetectorToken,
  createPublicDetectorToken,
  detectWatermarkInSTFT,
  embedWatermarkInSTFT,
  getWatermarkCapacity,
  readPublicDetectorToken,
} from './watermarkEngine';

export async function embedFingerprintWatermark(): Promise<boolean> {
  const {
    audioHistory,
    currentHistoryIndex,
    fingerprint,
    pushAudioHistory,
    setDetectionResult,
    setFingerprintPublicDetectorToken,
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

    const publicDetectorToken = await createPublicDetectorToken(fingerprint);
    const embedConfig = {
      ...fingerprint,
      publicDetectorToken,
    };
    const tokenProfile = readPublicDetectorToken(publicDetectorToken);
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

    let editResult = await embedWatermarkInSTFT({
      stftReal: currentState.stftReal,
      stftImag: currentState.stftImag,
      frames: currentState.frames,
      bins: currentState.bins,
      sampleRate: currentState.sampleRate || currentState.audioBuffer.sampleRate,
      config: embedConfig,
    });

    const audioCtx = new AudioContext();
    let rebuilt = buildAudioBufferFromSTFT(
      audioCtx,
      editResult.stftReal,
      editResult.stftImag,
      currentState.duration || currentState.audioBuffer.duration,
      currentState.sampleRate || currentState.audioBuffer.sampleRate,
    );
    let newSpectrogram = await processAudioToSpectrogram(rebuilt.audioBuffer);
    let verification = await detectWatermarkInSTFT({
      stftReal: newSpectrogram.stftReal,
      stftImag: newSpectrogram.stftImag,
      frames: newSpectrogram.frames,
      bins: newSpectrogram.bins,
      sampleRate: newSpectrogram.sampleRate,
      config: configFromPublicDetectorToken(embedConfig, publicDetectorToken),
    });

    for (let pass = 0; pass < 2 && verification.status !== 'detected'; pass++) {
      const reinforceBits = new Set(verification.lowConfidenceBits?.slice(0, 256) ?? []);
      editResult = await embedWatermarkInSTFT({
        stftReal: newSpectrogram.stftReal,
        stftImag: newSpectrogram.stftImag,
        frames: newSpectrogram.frames,
        bins: newSpectrogram.bins,
        sampleRate: newSpectrogram.sampleRate,
        config: embedConfig,
        targetBitIndexes: reinforceBits.size > 0 ? reinforceBits : undefined,
      });
      rebuilt = buildAudioBufferFromSTFT(
        audioCtx,
        editResult.stftReal,
        editResult.stftImag,
        currentState.duration || currentState.audioBuffer.duration,
        currentState.sampleRate || currentState.audioBuffer.sampleRate,
      );
      newSpectrogram = await processAudioToSpectrogram(rebuilt.audioBuffer);
      verification = await detectWatermarkInSTFT({
        stftReal: newSpectrogram.stftReal,
        stftImag: newSpectrogram.stftImag,
        frames: newSpectrogram.frames,
        bins: newSpectrogram.bins,
        sampleRate: newSpectrogram.sampleRate,
        config: configFromPublicDetectorToken(embedConfig, publicDetectorToken),
      });
    }
    await audioCtx.close();

    if (verification.status !== 'detected') {
      setDetectionResult(verification);
      setProcessingWarning(
        'Watermark embedding did not survive verification. Increase strength, lower redundancy, or use a longer, denser audio file.',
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
        watermarkBandProfile: tokenProfile.bandProfile,
        watermarkKeyId: tokenProfile.keyId,
        watermarkVerificationStatus: verification.status,
        watermarkCarriers: editResult.carriersUsed,
        dirtyFrameRange: editResult.dirtyFrameRange,
        dirtyBinRange: editResult.dirtyBinRange,
        clippedSamples: rebuilt.clippedSamples,
      },
    });

    setFingerprintPublicDetectorToken(publicDetectorToken);
    setDetectionResult({
      status: 'embedded',
      payload: verification.payload,
      confidence: verification.confidence,
      bitErrorRate: verification.bitErrorRate,
      validAuth: true,
      detectedBits: verification.detectedBits,
      totalBits: verification.totalBits,
      message: `Embedded and verified ${editResult.carriersUsed.toLocaleString()} keyed carrier pairs. Share the public detector token to allow detection.`,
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
    const detectConfig = configFromPublicDetectorToken(fingerprint, fingerprint.publicDetectorToken);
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
