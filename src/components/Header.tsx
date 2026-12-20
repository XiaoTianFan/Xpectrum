import { editorDuration } from '../lib/processors/mixing';
import { ChangeEvent, type RefObject, useEffect, useRef, useState } from 'react';
import { Activity, AudioLines, SlidersVertical, FolderOpen, Video, X, ArrowUpRight } from 'lucide-react';
import { useAppStore } from '../store';
import { processAudioToSpectrogram, warmUpDsp } from '../lib/audioEngine';
import { stopLiveInput } from '../lib/audioSession';
import type { ImportedRecording } from '../lib/recordings';
import { RecordingBar } from './RecordingBar';
import { AudioImportError, decodeMediaFile } from '../lib/importAudio';
import { formatTime } from '../lib/spectrogramView';

export type View = 'spectrogram' | 'metering';

interface HeaderProps {
  fileInputRef: RefObject<HTMLInputElement>;
  view: View;
  switchView: (view: View) => void;
  onOpen: () => void;
}

export function Header({ view, switchView, onOpen, fileInputRef }: HeaderProps) {
  const about = useRef<HTMLDialogElement>(null);
  const importRef = useRef<AbortController>(null);
  const [fileName, setFileName] = useState('');
  const [progress, setProgress] = useState<string | null>(null);
  const isProcessing = useAppStore(state => state.isProcessing);
  const hasFiles = useAppStore(state => state.recordings.length > 0);
  const tracks = useAppStore(state => state.audioTracks);
  const video = useAppStore(state => state.video);
  const videoVisible = useAppStore(state => state.videoVisible);
  const { openFiles, setIsProcessing, setProcessingWarning } = useAppStore.getState();
  useEffect(() => () => importRef.current?.abort(), []);

  // Subscribe to the displayed second, so playhead ticks only move the cursor.
  const timeLabel = useAppStore(state => {
    const current = state.audioHistory[state.currentHistoryIndex];
    if (!current) return '--:-- / --:--';
    const duration = editorDuration(state);
    return `${formatTime(state.playheadProgress * duration / 100)} / ${formatTime(duration)}`;
  });

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []) as File[];
    if (files.length) void openFilesFromPicker(files);
  };

  const openFilesFromPicker = async (files: File[], track?: number) => {
    if (isProcessing || importRef.current) return;
    if (track !== undefined && useAppStore.getState().audioHistory.length > 1 &&
        !window.confirm('Switch tracks and discard the edit history? Export your changes first.')) return;
    // Release the device as soon as a file is chosen, before decoding or
    // waiting for the live controls to unmount. Cancelling the picker keeps it.
    stopLiveInput();
    onOpen();
    warmUpDsp();
    const controller = new AbortController();
    importRef.current = controller;
    const { signal } = controller;
    const results: ImportedRecording[] = [];
    const failures: string[] = [];
    try {
      setIsProcessing(true);
      setProcessingWarning(null);
      // Decode sequentially to bound temporary memory. Cancellation leaves
      // the open set untouched. One bad file does not lose the other mixes.
      for (const [i, file] of files.entries()) {
        setFileName(file.name);
        const phase = (label: string) => {
          const step = files.length > 1 ? (i + 1) + ' / ' + files.length + ' · ' + label : label;
          setProgress(step);
          return { signal, update: (part: number) => setProgress(step + ' · ' + Math.round(part * 100) + '%') };
        };
        try {
          const { pcm, sourceDepth, tracks: next, video: picture } = await decodeMediaFile(file, phase('Reading audio'), track);
          const analysis = await processAudioToSpectrogram(pcm, phase('Analyzing audio'));
          if (signal.aborted) return;
          const sourceFileName = next && next.labels.length > 1
            ? file.name.replace(/(\.[^.]*)?$/, ' - track ' + (next.selected + 1) + '$1')
            : file.name;
          results.push({
            audio: { sourceFileName, sourceDepth, ...analysis,
              operation: { id: crypto.randomUUID(), type: 'load', createdAt: Date.now() } },
            tracks: next, video: picture,
          });
        } catch (error) {
          if (signal.aborted) return;
          const reason = error instanceof AudioImportError ? error.message :
            'This recording could not be analyzed. Try a shorter excerpt or a lower sample rate to reduce memory use.';
          failures.push(files.length > 1 ? file.name + ' — ' + reason : reason);
        }
      }
      if (results.length) openFiles(results, track !== undefined);
      if (failures.length) setProcessingWarning(failures[0] + (failures.length > 1
        ? ' (' + failures.length + ' files skipped)' : ''));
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
        <button className="wordmark" aria-label="About Xpectrum" aria-haspopup="dialog"
          title="About Xpectrum" onClick={() => about.current?.showModal()}>Xpectrum</button>
        <nav aria-label="Workspace view" className="view-switch">
          <button aria-pressed={view === 'spectrogram'} onClick={() => switchView('spectrogram')}>
            <Activity size={19} />Editor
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
          <input type="file" multiple aria-label="Open local audio or video files"
            ref={fileInputRef} onChange={handleFileChange} hidden />
          <button className="utility-button open-button" title="Open audio or video files locally in this browser" disabled={isProcessing} onClick={() => {
            fileInputRef.current?.click();
            warmUpDsp();
          }}>
            <FolderOpen size={18} aria-hidden="true" /><span>{hasFiles ? 'Open another' : 'Open'}</span>
          </button>
        </div>
        {progress && (
          <div className="processing-overlay import-progress" role="status">
            <span className="import-spinner" />
            <strong>{progress}</strong>
            <span>{fileName}</span>
            <button className="utility-button" onClick={() => {
              importRef.current?.abort();
              setProgress('Cancelling…');
            }}>Cancel</button>
          </div>
        )}
      </header>
      <dialog ref={about} className="about-dialog" aria-labelledby="about-title"
        onClick={e => { if (e.target === e.currentTarget) about.current?.close(); }}>
        <section>
          <button aria-label="Close About" onClick={() => about.current?.close()}><X size={19} /></button>
          <h2 id="about-title">About Xpectrum</h2>
          <p>Explore sound in a waveform or spectrogram, repair recordings, and compare mixes with live meters.</p>
          <p>Audio and video files are processed locally in your browser.</p>
          <a href="https://xiaotianfanx.com/" target="_blank" rel="noopener noreferrer">
            About the author · xiaotianfanx.com <ArrowUpRight size={16} aria-hidden="true" />
          </a>
        </section>
      </dialog>
      <div className="source-controls">
        <RecordingBar metering={view === 'metering'} />
        {tracks && (
          <div className="audio-tracks">
            <AudioLines size={18} aria-hidden="true" />
            {tracks.labels.length > 1 ? (
              <>
                <label htmlFor="audio-track">Audio track</label>
                <select id="audio-track" value={tracks.selected} disabled={isProcessing}
                  onChange={event => void openFilesFromPicker([tracks.file], Number(event.target.value))}>
                  {tracks.labels.map((label, i) => <option key={i} value={i}>{label}</option>)}
                </select>
              </>
            ) : <span>Surround audio mixed to stereo</span>}
            <span className="track-filename">{tracks.file.name}</span>
          </div>
        )}
      </div>
    </>
  );
}
