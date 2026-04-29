import { useEffect } from 'react';
import { useAppStore } from '../store';

let audioCtx: AudioContext | null = null;
let sourceNode: AudioBufferSourceNode | null = null;
let gainNode: GainNode | null = null;

let currentStartTime = 0;
let pauseOffset = 0;
let animationFrameId = 0;

export function useAudioPlayback() {
  const { 
    audioHistory, 
    currentHistoryIndex, 
    isPlaying, 
    setIsPlaying, 
    setPlayheadProgress,
    volume,
    selections
  } = useAppStore();

  const currentAudioState = currentHistoryIndex >= 0 ? audioHistory[currentHistoryIndex] : null;

  const getAudioContext = () => {
    if (!audioCtx) {
      audioCtx = new AudioContext();
    }
    return audioCtx;
  };

  const updatePlayhead = () => {
    if (!isPlaying || !currentAudioState?.audioBuffer) return;
    
    getAudioContext();
    const elapsedTime = audioCtx!.currentTime - currentStartTime + pauseOffset;
    const duration = currentAudioState.audioBuffer.duration;
    
    if (elapsedTime >= duration) {
      setIsPlaying(false);
      setPlayheadProgress(100);
      pauseOffset = 0;
      return;
    }
    
    setPlayheadProgress((elapsedTime / duration) * 100);
    animationFrameId = requestAnimationFrame(updatePlayhead);
  };

  useEffect(() => {
    if (!audioCtx || !gainNode) {
      getAudioContext();
      gainNode = audioCtx!.createGain();
      gainNode.connect(audioCtx!.destination);
    }
    if (gainNode) {
      gainNode.gain.value = volume / 100;
    }
  }, [volume]);

  useEffect(() => {
    if (isPlaying) {
      getAudioContext();
      if (audioCtx?.state === 'suspended') {
         audioCtx.resume();
      }
      
      const buffer = currentAudioState?.audioBuffer;
      if (!buffer) {
        setIsPlaying(false);
        return;
      }

      if (sourceNode) {
        sourceNode.disconnect();
      }

      sourceNode = audioCtx!.createBufferSource();
      sourceNode.buffer = buffer;
      sourceNode.connect(gainNode!);
      
      sourceNode.start(0, pauseOffset);
      currentStartTime = audioCtx!.currentTime;

      sourceNode.onended = () => {
        // Handled in updatePlayhead to stop precisely
      };

      animationFrameId = requestAnimationFrame(updatePlayhead);
    } else {
      if (sourceNode) {
        sourceNode.stop();
        sourceNode.disconnect();
        sourceNode = null;
        
        if (audioCtx) {
           pauseOffset += audioCtx.currentTime - currentStartTime;
        }
      }
      cancelAnimationFrame(animationFrameId);
    }
    
    return () => cancelAnimationFrame(animationFrameId);
  }, [isPlaying, currentAudioState?.audioBuffer]);

  const getSelectionTimeRange = () => {
    if (!currentAudioState?.audioBuffer || selections.length === 0) {
      return null;
    }

    let start = 1;
    let end = 0;
    for (const selection of selections) {
      const selectionStart = Math.min(selection.startX, selection.endX);
      const selectionEnd = Math.max(selection.startX, selection.endX);
      start = Math.min(start, selectionStart);
      end = Math.max(end, selectionEnd);
    }

    if (end <= start) return null;
    const duration = currentAudioState.audioBuffer.duration;
    return {
      startSeconds: start * duration,
      endSeconds: end * duration,
      startProgress: start * 100,
      endProgress: end * 100,
    };
  };

  const jumpToStart = () => {
    const range = getSelectionTimeRange();
    pauseOffset = range?.startSeconds ?? 0;
    setPlayheadProgress(range?.startProgress ?? 0);
    if (isPlaying) {
      setIsPlaying(false);
      setTimeout(() => setIsPlaying(true), 10);
    }
  };

  const jumpToEnd = () => {
    if (currentAudioState?.audioBuffer) {
      const range = getSelectionTimeRange();
      pauseOffset = range?.endSeconds ?? currentAudioState.audioBuffer.duration;
      setPlayheadProgress(range?.endProgress ?? 100);
      if (isPlaying) setIsPlaying(false);
    }
  };

  const jumpToProgress = (progressPercent: number) => {
    if (currentAudioState?.audioBuffer) {
      pauseOffset = (progressPercent / 100) * currentAudioState.audioBuffer.duration;
      setPlayheadProgress(progressPercent);
      if (isPlaying) {
        setIsPlaying(false);
        setTimeout(() => setIsPlaying(true), 10);
      }
    }
  };

  const getAudioCtx = getAudioContext;

  return { jumpToStart, jumpToEnd, jumpToProgress, getAudioCtx };
}
