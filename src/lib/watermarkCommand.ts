import { AudioHistoryState, FingerprintConfig, useAppStore } from '../store';
import { processAudioToSpectrogram } from './audioEngine';
import { configFromPublicDetectorToken, createPublicDetectorToken, readPublicDetectorToken } from './watermarkEngine';
import { FingerprintJob, FingerprintResult, processFingerprint } from './dsp/fingerprint';
import { compileKernel, loadKernel } from './dsp/kernel';
import { PcmAudio } from './dsp/pcm';

async function fingerprintJob(state: AudioHistoryState, config: FingerprintConfig, embed: boolean) {
  const makeJob = (): FingerprintJob => ({
    frames: state.frames,
    sampleRate: state.sampleRate,
    config: embed ? config : { ...config, privateEmbedKey: '' },
    samples: state.audioBuffer.planes.map((_, c) => state.audioBuffer.read(c)),
    embed,
  });
  const module = await compileKernel();
  let worker: Worker | undefined;
  let response: { result?: FingerprintResult; error?: string } | null = null;
  try {
    worker = new Worker(new URL('./dsp/fingerprint.worker.ts', import.meta.url), { type: 'module' });
    response = await new Promise<typeof response>(resolve => {
      worker.onmessage = e => resolve(e.data);
      worker.onerror = worker.onmessageerror = () => resolve(null);
      const job = makeJob();
      worker.postMessage({ job, module }, job.samples.map(samples => samples.buffer));
    });
  } catch {
    // A browser may block the worker or structured cloning of the module.
    // Recreate the job below from immutable PCM, never from a transferred view.
  } finally {
    worker?.terminate();
  }
  if (response?.error) throw new Error(response.error);
  if (response?.result) return response.result;
  return processFingerprint(await loadKernel(module), makeJob());
}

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
  if (!currentState?.audioBuffer) {
    setProcessingWarning('The current audio is not ready for watermark embedding.');
    return false;
  }

  setIsProcessing(true);
  setProcessingWarning(null);
  setDetectionResult(null);

  try {
    const publicDetectorToken = await createPublicDetectorToken(fingerprint);
    const embedConfig = {
      ...fingerprint,
      publicDetectorToken,
    };
    const tokenProfile = readPublicDetectorToken(publicDetectorToken);
    const { detection: verification, edit } = await fingerprintJob(currentState, embedConfig, true);
    if (!edit) {
      setDetectionResult(verification);
      setProcessingWarning(
        'Watermark embedding did not survive verification. Increase strength, lower redundancy, or use a longer, denser audio file.',
      );
      return false;
    }

    const pcm = PcmAudio.fromChannels(edit.samples, currentState.sampleRate);
    const analysis = await processAudioToSpectrogram(pcm);
    pushAudioHistory({
      sourceFileName: currentState.sourceFileName,
      sourceDepth: currentState.sourceDepth,
      ...analysis,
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
        watermarkCarriers: edit.carriersUsed,
        dirtyFrameRange: edit.dirtyFrameRange,
        dirtyBinRange: edit.dirtyBinRange,
        clippedSamples: edit.clippedSamples,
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
      message: `Embedded and verified ${edit.carriersUsed.toLocaleString()} keyed carrier pairs. Share the public detector token to allow detection.`,
    });

    if (edit.clippedSamples > 0) {
      setProcessingWarning(
        `${edit.clippedSamples.toLocaleString()} samples clipped during watermark embedding. Output was clamped; no automatic normalization was applied.`,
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
  if (!currentState?.audioBuffer) {
    setProcessingWarning('The current audio is not ready for watermark detection.');
    return false;
  }

  setIsProcessing(true);
  setProcessingWarning(null);
  setDetectionResult(null);

  try {
    const detectConfig = configFromPublicDetectorToken(fingerprint, fingerprint.publicDetectorToken);
    const { detection: result } = await fingerprintJob(currentState, detectConfig, false);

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
