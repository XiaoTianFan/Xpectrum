import { editorDuration } from '../lib/processors/mixing';
import { ChangeEvent, type RefObject, useRef } from 'react';
import {
  Activity,
  AudioLines,
  SlidersVertical,
  ChartNoAxesColumn,
  ChevronDown,
  FolderOpen,
  FileDown,
  Video,
  X,
  ArrowUpRight,
} from 'lucide-react';
import { useAppStore } from '../store';
import { cancelImport, openMedia, useImportStatus } from '../lib/console/files';
import { AgentButton } from './agent/AgentButton';
import { RecordingBar } from './RecordingBar';
import { formatTime } from '../lib/spectrogramView';

import { onConsole, popup, showChooser, useStudio, type View } from '../lib/console/actions';
import { useConsole } from '../lib/console/session';
import { recordingPhase, useTransport } from '../lib/console/transport';

function ConsoleTime() {
  const seconds = useTransport((s) => Math.floor(s.seconds));
  const duration = useConsole((s) => s.duration);
  return (
    <>
      {formatTime(seconds)} / {formatTime(Math.max(seconds, duration))}
    </>
  );
}

function MixdownButton({ disabled }: { disabled: boolean }) {
  const available = useConsole((s) => s.duration > 0);
  return (
    <button
      className="utility-button primary mixdown-launch"
      disabled={disabled || !available}
      aria-label="Mixdown"
      aria-haspopup="dialog"
      title="Mixdown"
      onClick={() => popup('mixdown')}
    >
      <FileDown size={18} aria-hidden="true" />
      <span>Mixdown</span>
    </button>
  );
}

interface HeaderProps {
  fileInputRef: RefObject<HTMLInputElement>;
  view: View;
  switchView: (view: View) => void;
  onOpen: () => void;
}

export function Header({ view, switchView, onOpen, fileInputRef }: HeaderProps) {
  const about = useRef<HTMLDialogElement>(null);
  const { progress, fileName } = useImportStatus();
  const isProcessing = useAppStore((state) => state.isProcessing);
  const hasFiles = useAppStore((state) => state.recordings.length > 0);
  const tracks = useAppStore((state) => state.audioTracks);
  const consoleMode = useStudio(onConsole);
  const capturing = useTransport((s) => s.midi || s.phase === 'checking' || recordingPhase(s.phase));
  const video = useAppStore((state) => state.video) && !consoleMode;
  const videoVisible = useAppStore((state) => state.videoVisible);
  // Subscribe to the displayed second, so playhead ticks only move the cursor.
  const timeLabel = useAppStore((state) => {
    const current = state.audioHistory[state.currentHistoryIndex];
    if (!current) return '--:-- / --:--';
    const duration = editorDuration(state);
    return `${formatTime((state.playheadProgress * duration) / 100)} / ${formatTime(duration)}`;
  });

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []) as File[];
    event.target.value = '';
    if (files.length) {
      onOpen();
      void openMedia(files);
    }
  };

  return (
    <>
      <header className={'app-header' + (video ? ' has-video' : '') + (view === 'console' ? ' has-mixdown' : '')}>
        <div className="app-brand">
          <button
            className="wordmark"
            aria-label="About Xpectrum"
            aria-haspopup="dialog"
            title="About Xpectrum"
            onClick={() => about.current?.showModal()}
          >
            Xpectrum
          </button>
          <AgentButton />
        </div>
        <nav aria-label="Workspace view" className="view-switch">
          <button
            aria-pressed={view === 'spectrogram'}
            disabled={consoleMode && capturing}
            title={consoleMode && capturing ? 'Finish recording to switch to Editor' : undefined}
            onClick={() => switchView('spectrogram')}
          >
            <Activity size={19} />
            Editor
          </button>
          <button aria-pressed={view === 'console'} onClick={() => switchView('console')}>
            <SlidersVertical size={17} />
            Console
          </button>
          <button aria-pressed={view === 'metering'} onClick={() => switchView('metering')}>
            <ChartNoAxesColumn size={20} />
            Meters
          </button>
        </nav>
        <div className="app-actions">
          <span className="playback-time" aria-label="Playback time">
            {consoleMode ? <ConsoleTime /> : timeLabel}
          </span>
          {video && (
            <button
              className="utility-button video-toggle"
              aria-label="Video preview"
              aria-pressed={videoVisible}
              title={videoVisible ? 'Hide video' : 'Show video'}
              disabled={isProcessing}
              onClick={() => useAppStore.getState().setVideoVisible(!videoVisible)}
            >
              <Video size={18} aria-hidden="true" />
              <span>Video</span>
            </button>
          )}
          {/* iOS Files can disable WAVs when an accept filter is present.
              Validate the selected bytes instead of relying on the provider's MIME tag. */}
          <input
            id="workspace-file-input"
            type="file"
            multiple
            aria-label="Open local audio, video, image or text files"
            ref={fileInputRef}
            onChange={handleFileChange}
            hidden
          />
          <button
            className="utility-button open-button"
            title="Open files, turn media into sound, record or set up devices"
            aria-haspopup="dialog"
            disabled={isProcessing || capturing}
            onClick={(e) => showChooser(e.currentTarget)}
          >
            <FolderOpen size={18} aria-hidden="true" />
            <span>{hasFiles ? 'Open another' : 'Open'}</span>
            <ChevronDown size={15} />
          </button>
          {view === 'console' && <MixdownButton disabled={isProcessing || capturing} />}
        </div>
        {progress && (
          <div className="processing-overlay import-progress" role="status">
            <span className="import-spinner" />
            <strong>{progress}</strong>
            <span>{fileName}</span>
            <button className="utility-button" onClick={cancelImport}>
              Cancel
            </button>
          </div>
        )}
      </header>
      <dialog
        ref={about}
        className="about-dialog"
        aria-labelledby="about-title"
        onClick={(e) => {
          if (e.target === e.currentTarget) about.current?.close();
        }}
      >
        <section>
          <button aria-label="Close About" onClick={() => about.current?.close()}>
            <X size={19} />
          </button>
          <h2 id="about-title">About Xpectrum</h2>
          <p>
            Record, edit and mix multitrack audio. Explore the waveform and spectrogram, repair recordings and check
            your mix with live meters.
          </p>
          <p>Turn images, video frames and text into sound. All media is processed locally in your browser.</p>
          <a href="/" target="_blank" rel="noopener noreferrer">
            Take the interactive tour <ArrowUpRight size={16} aria-hidden="true" />
          </a>
          <a href="/third-party-notices.txt" target="_blank" rel="noopener noreferrer">
            Credits and licenses <ArrowUpRight size={16} aria-hidden="true" />
          </a>
          <a href="https://xiaotianfanx.com/" target="_blank" rel="noopener noreferrer">
            About the author · xiaotianfanx.com <ArrowUpRight size={16} aria-hidden="true" />
          </a>
        </section>
      </dialog>
      {!consoleMode && (
        <div className="source-controls">
          <RecordingBar metering={view === 'metering'} />
          {tracks && (
            <div className="audio-tracks">
              <AudioLines size={18} aria-hidden="true" />
              {tracks.labels.length > 1 ? (
                <>
                  <label htmlFor="audio-track">Audio track</label>
                  <select
                    id="audio-track"
                    value={tracks.selected}
                    disabled={isProcessing}
                    onChange={(event) => {
                      onOpen();
                      void openMedia([tracks.file], Number(event.target.value));
                    }}
                  >
                    {tracks.labels.map((label, i) => (
                      <option key={i} value={i}>
                        {label}
                      </option>
                    ))}
                  </select>
                </>
              ) : (
                <span>Surround audio mixed to stereo</span>
              )}
              <span className="track-filename">{tracks.file.name}</span>
            </div>
          )}
        </div>
      )}
    </>
  );
}
