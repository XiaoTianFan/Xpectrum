import { ChangeEvent, useRef } from 'react';
import { useAppStore } from '../store';
import { decodeAudioFile, processAudioToSpectrogram } from '../lib/audioEngine';
import { formatTime } from '../lib/spectrogramView';

export function Header({ onUpload }: { onUpload: () => void }) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const {
    loadAudioDocument,
    isProcessing,
    setIsProcessing,
    setProcessingWarning,
    playheadProgress,
    audioHistory,
    currentHistoryIndex,
  } = useAppStore();

  const currentAudioState = currentHistoryIndex >= 0 ? audioHistory[currentHistoryIndex] : null;
  const hasAudio = !!currentAudioState?.audioBuffer;
  const duration = hasAudio
    ? currentAudioState?.duration ??
      currentAudioState?.audioBuffer?.duration ??
      0
    : 0;
  const currentSeconds =
    hasAudio && duration > 0
      ? Math.max(0, Math.min(duration, (playheadProgress / 100) * duration))
      : 0;
  const timeLabel = hasAudio
    ? `${formatTime(currentSeconds)} / ${formatTime(duration)}`
    : '--:-- / --:--';

  const handleUploadClick = () => {
    fileInputRef.current?.click();
  };

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    onUpload();
    let audioCtx: AudioContext | null = null;

    try {
      setIsProcessing(true);
      setProcessingWarning(null);
      
      // We create a temporary AudioContext just to decode (or we could use the shared one, but this is clean)
      audioCtx = new AudioContext();
      const audioBuffer = await decodeAudioFile(file, audioCtx);

      if (audioBuffer.numberOfChannels > 2) {
        setProcessingWarning('Xpectrum v1 supports mono and stereo files only. Please choose a file with one or two channels.');
        return;
      }
      
      const spectrogramData = await processAudioToSpectrogram(audioBuffer);
      
      loadAudioDocument({
        sourceFileName: file.name,
        audioBuffer,
        spectrogramUrl: spectrogramData.imageUrl,
        spectrogramPixels: spectrogramData.pixels,
        frames: spectrogramData.frames,
        bins: spectrogramData.bins,
        duration: spectrogramData.duration,
        sampleRate: spectrogramData.sampleRate,
        channels: spectrogramData.channels,
        stftReal: spectrogramData.stftReal,
        stftImag: spectrogramData.stftImag,
        operation: {
          id: crypto.randomUUID(),
          type: 'load',
          createdAt: Date.now(),
        }
      });

    } catch (err) {
      console.error("Failed to load audio:", err);
      setProcessingWarning('Failed to load audio file. Please try another mono or stereo audio file.');
    } finally {
      if (audioCtx && audioCtx.state !== 'closed') {
        await audioCtx.close();
      }
      setIsProcessing(false);
      // Reset input so the same file can be selected again
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  return (
    <header className="bg-surface-main font-epilogue tracking-tight flex justify-between items-center gap-2 px-3 h-13 lg:px-8 lg:h-16 shrink-0 border-b border-surface-border">
      <div className="text-lg lg:text-2xl font-bold tracking-tighter text-brand-blue">Xpectrum</div>
      <div className="truncate text-xs sm:text-base lg:text-xl font-medium tabular-nums" aria-label="Playback time">
        <span aria-hidden className="hidden lg:inline text-stone-400">— </span>
        {timeLabel}
        <span aria-hidden className="hidden lg:inline text-stone-400"> —</span>
      </div>
      <label htmlFor="header-audio-upload" className="sr-only">
        Upload audio file
      </label>
      <input
        id="header-audio-upload"
        type="file"
        accept="audio/*"
        ref={fileInputRef}
        onChange={handleFileChange}
        className="hidden"
      />
      <button
        onClick={handleUploadClick}
        disabled={isProcessing}
        className="font-epilogue tracking-tight text-sm font-normal leading-[19px] px-3 min-h-11 lg:min-h-0 lg:px-4 py-1.5 border border-stone-300 rounded-sm enabled:hover:text-brand-blue enabled:hover:border-brand-blue disabled:opacity-50 disabled:cursor-not-allowed transition-colors duration-200 cursor-pointer"
      >
        Upload
      </button>
    </header>
  );
}
