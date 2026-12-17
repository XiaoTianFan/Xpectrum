import { ChangeEvent, type RefObject, useEffect, useRef, useState } from 'react';
import { Activity, SlidersVertical, Upload } from 'lucide-react';
import { useAppStore } from '../store';
import { processAudioToSpectrogram, warmUpDsp } from '../lib/audioEngine';
import { stopLiveInput } from '../lib/audioSession';
import { AudioImportError, decodeAudioFile } from '../lib/importAudio';
import { formatTime } from '../lib/spectrogramView';

export type View = 'spectrogram' | 'metering';

interface HeaderProps {
  fileInputRef: RefObject<HTMLInputElement>;
  view: View;
  switchView: (view: View) => void;
  onUpload: () => void;
}

export function Header({ view, switchView, onUpload, fileInputRef }: HeaderProps) {
  const importRef = useRef<AbortController>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const isProcessing = useAppStore(state => state.isProcessing);
  const { loadAudioDocument, setIsProcessing, setProcessingWarning } = useAppStore.getState();
  useEffect(() => () => importRef.current?.abort(), []);

  // Subscribe to the displayed second, so playhead ticks only move the cursor.
  const timeLabel = useAppStore(state => {
    const current = state.audioHistory[state.currentHistoryIndex];
    if (!current) return '--:-- / --:--';
    return `${formatTime(state.playheadProgress * current.duration / 100)} / ${formatTime(current.duration)}`;
  });

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file || isProcessing) return;
    // Release the device as soon as a file is chosen, before decoding or
    // waiting for the live controls to unmount. Cancelling the picker keeps it.
    stopLiveInput();
    onUpload();
    warmUpDsp();
    const controller = new AbortController();
    importRef.current = controller;
    const { signal } = controller;
    const phase = (label: string) => {
      setProgress(label);
      return { signal, update: (part: number) => setProgress(`${label} · ${Math.round(part * 100)}%`) };
    };
    try {
      setIsProcessing(true);
      setProcessingWarning(null);
      const pcm = await decodeAudioFile(file, phase('Reading audio'));
      const analysis = await processAudioToSpectrogram(pcm, phase('Analyzing audio'));
      if (!signal.aborted) {
        loadAudioDocument({
          sourceFileName: file.name, ...analysis,
          operation: { id: crypto.randomUUID(), type: 'load', createdAt: Date.now() },
        });
      }
    } catch (error) {
      if (!signal.aborted) {
        if (!(error instanceof AudioImportError)) console.error('Audio import failed', error);
        setProcessingWarning(error instanceof AudioImportError ? error.message :
          'This recording could not be analyzed. Try a shorter excerpt or a lower sample rate to reduce memory use.');
      }
    } finally {
      importRef.current = null;
      setProgress(null);
      setIsProcessing(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  return (
    <header className="app-header">
      <div className="wordmark">Xpectrum</div>
      <nav aria-label="Workspace view" className="view-switch">
        <button aria-pressed={view === 'spectrogram'} onClick={() => switchView('spectrogram')}>
          <Activity size={19} />Spectrogram
        </button>
        <button aria-pressed={view === 'metering'} onClick={() => switchView('metering')}>
          <SlidersVertical size={17} />Metering
        </button>
      </nav>
      <div className="app-actions">
        <span className="playback-time" aria-label="Playback time">{timeLabel}</span>
        {/* iOS Files can disable WAVs when an accept filter is present.
            Validate the selected bytes instead of relying on the provider's MIME tag. */}
        <input type="file" id="header-audio-upload" aria-label="Upload audio file"
          ref={fileInputRef} onChange={handleFileChange} hidden />
        <button className="utility-button upload-button" disabled={isProcessing} onClick={() => {
          fileInputRef.current?.click();
          warmUpDsp();
        }}>
          <Upload size={17} />Upload
        </button>
      </div>
      {progress && (
        <div className="processing-overlay import-progress" role="status">
          <span className="import-spinner" />
          <strong>{progress}</strong>
          <span>{fileInputRef.current?.files?.[0]?.name}</span>
          <button className="utility-button" onClick={() => {
            importRef.current?.abort();
            setProgress('Cancelling…');
          }}>Cancel</button>
        </div>
      )}
    </header>
  );
}
