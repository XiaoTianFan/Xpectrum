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
    volume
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

  const jumpToStart = () => {
    pauseOffset = 0;
    setPlayheadProgress(0);
    if (isPlaying) {
      setIsPlaying(false);
      setTimeout(() => setIsPlaying(true), 10);
    }
  };

  const jumpToEnd = () => {
    if (currentAudioState?.audioBuffer) {
      pauseOffset = currentAudioState.audioBuffer.duration;
      setPlayheadProgress(100);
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
