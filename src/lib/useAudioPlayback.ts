import { useEffect, useMemo } from 'react';
import { AudioHistoryState, SelectionArea, useAppStore } from '../store';

let audioCtx: AudioContext | null = null;
let workletNode: AudioWorkletNode | null = null;
let gainNode: GainNode | null = null;
let loadedBufferKey: string | null = null;
let loadingGraphPromise: Promise<void> | null = null;
let animationFrameId = 0;
let pauseOffsetSeconds = 0;
let latestWorkletPositionSeconds = 0;
let endedPlayback = false;

// Mobile browsers may only unlock audio during the original click or key event.
export function toggleAudioPlayback() {
  const state = useAppStore.getState();
  const buffer = getCurrentBuffer();
  if (!state.isPlaying && !state.isProcessing && buffer) {
    try {
      const context = getPlaybackContext(buffer);
      if (context.state !== 'running') void context.resume().catch(reportPlaybackError);
    } catch (error) {
      reportPlaybackError(error);
      return;
    }
  }
  state.togglePlayback();
}

function reportPlaybackError(error: unknown) {
  console.error('Failed to start audio playback', error);
  const state = useAppStore.getState();
  state.setIsPlaying(false);
  state.setProcessingWarning('Playback failed. Check that this page uses HTTPS and allows audio, then try again.');
}

export function useAudioPlayback() {
  const {
    audioHistory,
    currentHistoryIndex,
    isPlaying,
    setIsPlaying,
    setPlayheadProgress,
    volume,
    selections,
  } = useAppStore();

  const currentAudioState = currentHistoryIndex >= 0 ? audioHistory[currentHistoryIndex] : null;
  const currentBuffer = currentAudioState?.audioBuffer ?? null;
  const documentId = audioHistory[0]?.operation?.id;
  const currentBufferKey = useMemo(
    () => getBufferKey(currentAudioState, currentHistoryIndex),
    [currentAudioState, currentHistoryIndex],
  );

  useEffect(() => {
    pauseOffsetSeconds = 0;
    latestWorkletPositionSeconds = 0;
    endedPlayback = false;
  }, [documentId]);

  useEffect(() => {
    if (!currentBuffer) {
      stopPlaybackGraph();
      pauseOffsetSeconds = 0;
      latestWorkletPositionSeconds = 0;
      setIsPlaying(false);
      setPlayheadProgress(0);
      return;
    }

    pauseOffsetSeconds = clampSeconds(pauseOffsetSeconds, currentBuffer.duration);
    latestWorkletPositionSeconds = clampSeconds(latestWorkletPositionSeconds, currentBuffer.duration);
    setPlayheadProgress(secondsToProgress(pauseOffsetSeconds, currentBuffer.duration));

    if (!useAppStore.getState().isPlaying) {
      workletNode?.port.postMessage({ type: 'seek', offsetSamples: secondsToSamples(pauseOffsetSeconds, currentBuffer.sampleRate) });
    }
  }, [currentBuffer, currentBufferKey, setIsPlaying, setPlayheadProgress]);

  useEffect(() => {
    if (gainNode) {
      gainNode.gain.value = volume / 100;
    }
  }, [volume]);

  useEffect(() => {
    if (!currentBuffer) return;

    if (isPlaying) {
      if (endedPlayback || pauseOffsetSeconds >= currentBuffer.duration) {
        endedPlayback = false;
        pauseOffsetSeconds = 0;
        latestWorkletPositionSeconds = 0;
        setPlayheadProgress(0);
      }

      void startWorkletPlayback(currentBuffer, currentBufferKey, pauseOffsetSeconds);
      animationFrameId = requestAnimationFrame(updatePlayheadFromWorklet);
      return () => cancelAnimationFrame(animationFrameId);
    }

    workletNode?.port.postMessage({ type: 'pause' });
    if (!endedPlayback) {
      pauseOffsetSeconds = latestWorkletPositionSeconds;
    }
    cancelAnimationFrame(animationFrameId);
  }, [currentBuffer, currentBufferKey, isPlaying]);

  useEffect(() => {
    return () => cancelAnimationFrame(animationFrameId);
  }, []);

  const getSelectionTimeRange = () => {
    if (!currentBuffer || selections.length === 0) {
      return null;
    }

    return getSelectionPlaybackRange(selections, currentBuffer.duration);
  };

  const jumpToStart = () => {
    const duration = currentBuffer?.duration ?? 0;
    const range = getSelectionTimeRange();
    const nextOffset = range?.startSeconds ?? 0;
    seekToSeconds(nextOffset, duration, currentBuffer?.sampleRate ?? 1);

    if (isPlaying && currentBuffer) {
      void startWorkletPlayback(currentBuffer, currentBufferKey, pauseOffsetSeconds);
    }
  };

  const jumpToEnd = () => {
    if (!currentBuffer) return;

    const range = getSelectionTimeRange();
    const nextOffset = range?.endSeconds ?? currentBuffer.duration;
    seekToSeconds(nextOffset, currentBuffer.duration, currentBuffer.sampleRate);

    if (isPlaying) {
      setIsPlaying(false);
    }
  };

  const jumpToProgress = (progressPercent: number) => {
    if (!currentBuffer) return;

    const nextOffset = (clampProgress(progressPercent) / 100) * currentBuffer.duration;
    seekToSeconds(nextOffset, currentBuffer.duration, currentBuffer.sampleRate);

    if (isPlaying) {
      void startWorkletPlayback(currentBuffer, currentBufferKey, pauseOffsetSeconds);
    }
  };

  const getAudioCtx = async () => {
    if (currentBuffer) {
      await ensurePlaybackGraph(currentBuffer, currentBufferKey);
    } else if (!audioCtx) {
      audioCtx = new AudioContext();
    }

    return audioCtx!;
  };

  return { jumpToStart, jumpToEnd, jumpToProgress, getAudioCtx };
}

export function getSelectionPlaybackRange(selections: SelectionArea[], duration: number) {
  if (selections.length === 0 || duration <= 0) return null;

  let start = 1;
  let end = 0;

  for (const selection of selections) {
    const selectionStart = Math.min(selection.startX, selection.endX);
    const selectionEnd = Math.max(selection.startX, selection.endX);
    start = Math.min(start, selectionStart);
    end = Math.max(end, selectionEnd);
  }

  if (end <= start) return null;

  return {
    startSeconds: start * duration,
    endSeconds: end * duration,
    startProgress: start * 100,
    endProgress: end * 100,
  };
}

export async function seekPlaybackToProgress(progressPercent: number) {
  const state = useAppStore.getState();
  const currentAudioState = state.currentHistoryIndex >= 0 ? state.audioHistory[state.currentHistoryIndex] : null;
  const currentBuffer = currentAudioState?.audioBuffer ?? null;

  if (!currentBuffer) return;

  const currentBufferKey = getBufferKey(currentAudioState, state.currentHistoryIndex);
  const nextOffset = (clampProgress(progressPercent) / 100) * currentBuffer.duration;
  seekToSeconds(nextOffset, currentBuffer.duration, currentBuffer.sampleRate);

  if (state.isPlaying) {
    await startWorkletPlayback(currentBuffer, currentBufferKey, pauseOffsetSeconds);
  }
}

async function startWorkletPlayback(buffer: AudioBuffer, bufferKey: string | null, offsetSeconds: number) {
  try {
    await ensurePlaybackGraph(buffer, bufferKey);
    if (!audioCtx || !workletNode) return;
    if (audioCtx.state !== 'running') await audioCtx.resume();
  } catch (error) {
    reportPlaybackError(error);
    return;
  }
  // The user can pause or load a new file while the worklet downloads.
  if (!useAppStore.getState().isPlaying || getCurrentBuffer() !== buffer) return;

  const clampedOffset = clampSeconds(offsetSeconds, buffer.duration);
  pauseOffsetSeconds = clampedOffset;
  latestWorkletPositionSeconds = clampedOffset;
  endedPlayback = false;
  workletNode.port.postMessage({
    type: 'play',
    offsetSamples: secondsToSamples(clampedOffset, buffer.sampleRate),
  });
}

async function ensurePlaybackGraph(buffer: AudioBuffer, bufferKey: string | null) {
  if (loadingGraphPromise) {
    await loadingGraphPromise;
  }

  const context = getPlaybackContext(buffer);
  if (workletNode && workletNode.channelCount !== buffer.numberOfChannels) stopPlaybackGraph();
  if (!workletNode || !gainNode) {
    loadingGraphPromise = createPlaybackGraph(context, buffer);
    try {
      await loadingGraphPromise;
    } finally {
      loadingGraphPromise = null;
    }
    loadedBufferKey = null;
  }

  if (loadedBufferKey !== bufferKey && workletNode) {
    const channels = Array.from({ length: buffer.numberOfChannels }, (_, channelIndex) =>
      new Float32Array(buffer.getChannelData(channelIndex)),
    );
    const transfer = channels.map((channel) => channel.buffer);
    workletNode.port.postMessage(
      {
        type: 'load',
        channels,
        length: buffer.length,
      },
      transfer,
    );
    loadedBufferKey = bufferKey;
  }
}

function getPlaybackContext(buffer: AudioBuffer) {
  if (!audioCtx || audioCtx.state === 'closed' || audioCtx.sampleRate !== buffer.sampleRate) {
    stopPlaybackGraph();
    if (audioCtx && audioCtx.state !== 'closed') void audioCtx.close();
    audioCtx = new AudioContext({ sampleRate: buffer.sampleRate });
  }
  return audioCtx;
}

async function createPlaybackGraph(context: AudioContext, buffer: AudioBuffer) {
  await context.audioWorklet.addModule(`${import.meta.env.BASE_URL}xpectrum-audio-worklet.js`);
  if (context !== audioCtx) return;

  gainNode = audioCtx.createGain();
  gainNode.gain.value = useAppStore.getState().volume / 100;
  gainNode.connect(audioCtx.destination);

  workletNode = new AudioWorkletNode(audioCtx, 'xpectrum-playback-processor', {
    numberOfInputs: 0,
    numberOfOutputs: 1,
    outputChannelCount: [buffer.numberOfChannels],
    channelCount: buffer.numberOfChannels,
    channelCountMode: 'explicit',
    channelInterpretation: 'speakers',
  });

  workletNode.port.onmessage = (event) => {
    const message = event.data;
    const state = useAppStore.getState();
    const buffer = getCurrentBuffer();
    const duration = buffer?.duration ?? 0;
    const sampleRate = buffer?.sampleRate ?? audioCtx?.sampleRate ?? 1;

    if (message.type === 'position') {
      latestWorkletPositionSeconds = clampSeconds(message.samples / sampleRate, duration);
    }

    if (message.type === 'ended') {
      latestWorkletPositionSeconds = duration;
      pauseOffsetSeconds = 0;
      endedPlayback = true;
      state.setPlayheadProgress(100);
      state.setIsPlaying(false);
    }
  };

  workletNode.connect(gainNode);
}

function stopPlaybackGraph() {
  workletNode?.port.postMessage({ type: 'pause' });
  if (workletNode) workletNode.port.onmessage = null;
  workletNode?.disconnect();
  gainNode?.disconnect();

  workletNode = null;
  gainNode = null;
  loadedBufferKey = null;
}

function updatePlayheadFromWorklet() {
  const state = useAppStore.getState();
  const buffer = getCurrentBuffer();

  if (!state.isPlaying || !buffer) return;

  pauseOffsetSeconds = clampSeconds(latestWorkletPositionSeconds, buffer.duration);
  state.setPlayheadProgress(secondsToProgress(pauseOffsetSeconds, buffer.duration));
  animationFrameId = requestAnimationFrame(updatePlayheadFromWorklet);
}

function seekToSeconds(seconds: number, duration: number, sampleRate: number) {
  pauseOffsetSeconds = clampSeconds(seconds, duration);
  latestWorkletPositionSeconds = pauseOffsetSeconds;
  endedPlayback = false;
  useAppStore.getState().setPlayheadProgress(secondsToProgress(pauseOffsetSeconds, duration));
  workletNode?.port.postMessage({
    type: 'seek',
    offsetSamples: secondsToSamples(pauseOffsetSeconds, sampleRate),
  });
}

function getCurrentBuffer() {
  const state = useAppStore.getState();
  const currentState = state.currentHistoryIndex >= 0 ? state.audioHistory[state.currentHistoryIndex] : null;
  return currentState?.audioBuffer ?? null;
}

function getBufferKey(audioState: AudioHistoryState | null, index: number) {
  const buffer = audioState?.audioBuffer;
  if (!buffer) return null;

  return [
    index,
    audioState?.operation?.id ?? 'unknown',
    buffer.length,
    buffer.sampleRate,
    buffer.numberOfChannels,
  ].join(':');
}

function secondsToSamples(seconds: number, sampleRate: number) {
  return Math.round(seconds * sampleRate);
}

function secondsToProgress(seconds: number, duration: number) {
  if (duration <= 0) return 0;
  return clampProgress((seconds / duration) * 100);
}

function clampSeconds(seconds: number, duration: number) {
  if (!Number.isFinite(seconds)) return 0;
  return Math.max(0, Math.min(duration, seconds));
}

function clampProgress(progress: number) {
  if (!Number.isFinite(progress)) return 0;
  return Math.max(0, Math.min(100, progress));
}
