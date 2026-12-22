import { lazy, Suspense, useRef } from 'react';
import { Pause, Play, Repeat, SkipBack, Square, Volume2, VolumeX } from 'lucide-react';
import { useAppStore } from '../../store';
import { popup } from '../../lib/console/actions';
import { faderLabel, mutedDb, timecode } from '../../lib/console/model';
import { commit, useConsole } from '../../lib/console/session';
import { recordingPhase, seek, setVolume, stopConsole, toggleConsole, useTransport } from '../../lib/console/transport';
import { CueButton, discard, TakeStatus } from './AudioSetup';
import { parameterReset } from '../parameterReset';
import { PauseModeControl } from '../PauseModeControl';

const MidiRecord = lazy(() => import('./PianoRoll').then((module) => ({ default: module.MidiRecord })));

function Clock() {
  const duration = useConsole((s) => s.duration);
  const seconds = useTransport((s) => s.seconds);
  const connecting = useTransport((s) => s.phase === 'checking');
  const capturing = useTransport((s) => recordingPhase(s.phase));
  const end = Math.max(duration, seconds);
  return (
    <div className="seek">
      {connecting ? (
        <span className="take-status" role="status">
          Connecting…
        </span>
      ) : capturing ? (
        <TakeStatus />
      ) : (
        <span>
          {timecode(seconds)} / {timecode(end)}
        </span>
      )}
      <input
        type="range"
        min={0}
        max={end || 1}
        aria-label="Console position"
        step="any"
        value={seconds}
        disabled={!end || capturing}
        onChange={(e) => seek(e.target.valueAsNumber)}
      />
    </div>
  );
}

function MonitorVolume() {
  const volume = useTransport((s) => s.volume);
  const restore = useRef(0);
  const muted = volume <= mutedDb;
  return (
    <div className="console-volume">
      <button
        aria-label={muted ? 'Unmute console output' : 'Mute console output'}
        onClick={() => {
          if (!muted) restore.current = volume;
          setVolume(muted ? restore.current : mutedDb);
        }}
      >
        {muted ? <VolumeX size={22} /> : <Volume2 size={22} />}
      </button>
      <output>{faderLabel(volume)} dB</output>
      <input
        aria-label="Monitor volume"
        title="Listening volume only"
        type="range"
        min={mutedDb}
        max={12}
        step={0.1}
        value={volume}
        {...parameterReset(() => setVolume(0))}
        onChange={(e) => setVolume(e.target.valueAsNumber)}
      />
    </div>
  );
}

export function ConsoleTransport() {
  const phase = useTransport((s) => s.phase);
  const hasAudio = useConsole((s) => s.duration > 0);
  const loop = useConsole((s) => s.project.loop);
  const track = useConsole((s) => s.project.tracks.find((t) => t.id === s.track && t.kind === 'instrument'));
  const midi = useTransport((s) => s.midi);
  const processing = useAppStore((s) => s.isProcessing);
  const playing = phase === 'playing' || phase === 'preparing';
  const recording = phase === 'recording';
  const connecting = phase === 'checking';
  const finishing = phase === 'stopping' || phase === 'saving';
  return (
    <footer aria-label="Console playback" className="transport console-transport with-seek">
      <Clock />
      <div className="console-buttons">
        {recording ? (
          <CueButton compact />
        ) : (
          <>
            <button disabled={processing} onClick={() => seek(0)} title="Return to start" aria-label="Return to start">
              <SkipBack size={20} fill="currentColor" />
            </button>
            <button
              className="blue-play"
              aria-label={playing ? 'Pause' : 'Play'}
              disabled={processing || connecting || !hasAudio}
              onClick={toggleConsole}
            >
              {playing ? (
                <Pause size={22} fill="currentColor" />
              ) : (
                <Play size={22} fill="currentColor" className="ml-0.5" />
              )}
            </button>
          </>
        )}
        <button
          aria-label={recording ? 'Stop and keep' : 'Stop'}
          title={recording ? 'Stop and keep' : 'Stop'}
          disabled={processing && !recording}
          onClick={() => stopConsole(true)}
        >
          <Square size={19} fill="currentColor" />
        </button>
        {midi || (track && !recording && !finishing && !connecting) ? (
          <Suspense
            fallback={
              <button className="red-record" aria-label="Loading MIDI" disabled>
                <i />
              </button>
            }
          >
            <MidiRecord track={track} />
          </Suspense>
        ) : (
          <button
            className="red-record"
            aria-label={
              connecting
                ? 'Connecting input'
                : recording
                  ? 'Finish recording'
                  : finishing
                    ? 'Finishing recording'
                    : 'Record'
            }
            title={
              connecting
                ? 'Connecting input…'
                : recording
                  ? 'Finish recording'
                  : finishing
                    ? 'Finishing recording'
                    : 'Record audio'
            }
            disabled={connecting || finishing || (processing && !recording)}
            aria-pressed={recording}
            onClick={() => (recording ? stopConsole() : popup('record'))}
          >
            <i />
          </button>
        )}
        {recording ? (
          <button className="studio-link" onClick={discard}>
            Discard
          </button>
        ) : (
          <button
            aria-label="Loop"
            title="Loop time range or entire timeline"
            aria-pressed={loop}
            disabled={processing || connecting || !hasAudio}
            onClick={() => commit('Toggle loop', (p) => ({ ...p, loop: !p.loop }))}
          >
            <Repeat size={22} />
          </button>
        )}
        {!recording && !finishing && <PauseModeControl />}
      </div>
      <MonitorVolume />
    </footer>
  );
}
