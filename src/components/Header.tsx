import { ChangeEvent, type RefObject, useEffect, useRef, useState } from 'react';
import { Activity, AudioLines, SlidersVertical, Upload, Video } from 'lucide-react';
import { useAppStore } from '../store';
import { processAudioToSpectrogram, warmUpDsp } from '../lib/audioEngine';
import { stopLiveInput } from '../lib/audioSession';
import { AudioImportError, decodeMediaFile } from '../lib/importAudio';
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
  const tracks = useAppStore(state => state.audioTracks);
  const video = useAppStore(state => state.video);
  const videoVisible = useAppStore(state => state.videoVisible);
  const { loadAudioDocument, setIsProcessing, setProcessingWarning } = useAppStore.getState();
  useEffect(() => () => importRef.current?.abort(), []);

  // Subscribe to the displayed second, so playhead ticks only move the cursor.
  const timeLabel = useAppStore(state => {
    const current = state.audioHistory[state.currentHistoryIndex];
    if (!current) return '--:-- / --:--';
    return `${formatTime(state.playheadProgress * current.duration / 100)} / ${formatTime(current.duration)}`;
  });

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (file) void openFile(file);
  };

  const openFile = async (file: File, track?: number) => {
    if (isProcessing || importRef.current) return;
    if (track !== undefined && useAppStore.getState().audioHistory.length > 1 &&
        !window.confirm('Switch tracks and discard the edit history? Save your changes as a WAV first.')) return;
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
      const { pcm, tracks: next, video: picture } = await decodeMediaFile(file, phase('Reading audio'), track);
      const analysis = await processAudioToSpectrogram(pcm, phase('Analyzing audio'));
      if (!signal.aborted) {
        const sourceFileName = next && next.labels.length > 1
          ? file.name.replace(/(\.[^.]*)?$/, ' - track ' + (next.selected + 1) + '$1')
          : file.name;
        loadAudioDocument({
          sourceFileName, ...analysis,
          operation: { id: crypto.randomUUID(), type: 'load', createdAt: Date.now() },
        }, next, picture);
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
    <>
      <header className={'app-header' + (video ? ' has-video' : '')}>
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
          {video && (
            <button className="utility-button video-toggle" aria-label="Video preview" aria-pressed={videoVisible}
              title={videoVisible ? 'Hide video' : 'Show video'} disabled={isProcessing}
              onClick={() => useAppStore.getState().setVideoVisible(!videoVisible)}>
              <Video size={18} aria-hidden="true" /><span>Video</span>
            </button>
          )}
          {/* iOS Files can disable WAVs when an accept filter is present.
              Validate the selected bytes instead of relying on the provider's MIME tag. */}
          <input type="file" id="header-audio-upload" aria-label="Upload audio or video file"
            ref={fileInputRef} onChange={handleFileChange} hidden />
          <button className="utility-button upload-button" aria-label="Upload" title="Open audio or video" disabled={isProcessing} onClick={() => {
            fileInputRef.current?.click();
            warmUpDsp();
          }}>
            <Upload size={17} /><span>Upload</span>
          </button>
        </div>
        {progress && (
          <div className="processing-overlay import-progress" role="status">
            <span className="import-spinner" />
            <strong>{progress}</strong>
            <span>{fileInputRef.current?.files?.[0]?.name ?? tracks?.file.name}</span>
            <button className="utility-button" onClick={() => {
              importRef.current?.abort();
              setProgress('Cancelling…');
            }}>Cancel</button>
          </div>
        )}
      </header>
      {tracks && (
        <div className="audio-tracks">
          <AudioLines size={18} aria-hidden="true" />
          {tracks.labels.length > 1 ? (
            <>
              <label htmlFor="audio-track">Audio track</label>
              <select id="audio-track" value={tracks.selected} disabled={isProcessing}
                onChange={event => void openFile(tracks.file, Number(event.target.value))}>
                {tracks.labels.map((label, i) => <option key={i} value={i}>{label}</option>)}
              </select>
            </>
          ) : <span>Surround audio mixed to stereo</span>}
          <span className="track-filename">{tracks.file.name}</span>
        </div>
      )}
    </>
  );
}
