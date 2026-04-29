import { ChangeEvent, useRef } from 'react';
import { useAppStore } from '../store';
import { decodeAudioFile, processAudioToSpectrogram } from '../lib/audioEngine';

export function Header() {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const { pushAudioHistory, setIsProcessing } = useAppStore();

  const handleUploadClick = () => {
    fileInputRef.current?.click();
  };

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    try {
      setIsProcessing(true);
      
      // We create a temporary AudioContext just to decode (or we could use the shared one, but this is clean)
      const audioCtx = new AudioContext();
      const audioBuffer = await decodeAudioFile(file, audioCtx);

      if (audioBuffer.numberOfChannels > 2) {
        alert("Xpectrum v1 supports mono and stereo files only. Please choose a file with one or two channels.");
        return;
      }
      
      const spectrogramData = await processAudioToSpectrogram(audioBuffer);
      
      pushAudioHistory({
        audioBuffer,
        spectrogramUrl: spectrogramData.imageUrl,
        spectrogramPixels: spectrogramData.pixels,
        frames: spectrogramData.frames,
        bins: spectrogramData.bins,
        duration: spectrogramData.duration,
        sampleRate: spectrogramData.sampleRate,
        channels: spectrogramData.channels,
        stftReal: spectrogramData.stftReal,
        stftImag: spectrogramData.stftImag
      });

    } catch (err) {
      console.error("Failed to load audio:", err);
      alert("Failed to load audio file. Please try another.");
    } finally {
      setIsProcessing(false);
      // Reset input so the same file can be selected again
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  return (
    <header className="bg-surface-main font-epilogue tracking-tight text-stone-800 flex justify-between items-center w-full px-8 h-16 shrink-0 z-20 border-b border-surface-border">
      <div className="flex items-center gap-12">
        <div className="text-[24px] leading-[39px] font-bold tracking-tighter text-brand-blue">Xpectrum</div>
      </div>
      <input
        type="file"
        accept="audio/*"
        ref={fileInputRef}
        onChange={handleFileChange}
        className="hidden"
      />
      <button 
        onClick={handleUploadClick}
        className="font-epilogue tracking-tight text-sm font-normal leading-[19px] px-4 py-1.5 border border-stone-300 rounded-sm hover:text-brand-blue hover:border-brand-blue transition-colors duration-200 cursor-pointer"
      >
        Upload
      </button>
    </header>
  );
}
