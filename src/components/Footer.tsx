import { editorDuration } from '../lib/processors/mixing';
import { parameterReset } from './parameterReset';
import { useEffect, useRef, type ChangeEvent, type MouseEvent } from 'react';
import { AudioLines, Headphones, Link2, Pause, Play, Repeat, SkipBack, SkipForward, Volume1, Volume2, VolumeX, X } from 'lucide-react';
import { playbackDb } from '../lib/loudnessMatch';
import { gainLabel, maxGainDb, muteDb } from '../lib/playbackGain';
import { speeds } from '../lib/dsp/playbackRate';
import { formatTime } from '../lib/spectrogramView';
import { useAppStore } from '../store';
import { useAudioPlayback, toggleAudioPlayback } from '../lib/useAudioPlayback';
import { PauseModeControl } from './PauseModeControl';

export function Footer({ metering }: { metering: boolean }) {
  const isPlaying = useAppStore(state => state.isPlaying);
  const isProcessing = useAppStore(state => state.isProcessing);
  const isLooping = useAppStore(state => state.isLooping);
  const hasSelection = useAppStore(state => (state.loopOverride ?? state.selections).length > 0);
  const canAudition = useAppStore(state => state.selections.length > 0);
  const { toggleLoop } = useAppStore.getState();
  const { jumpPrevious, jumpNext, jumpToProgress } = useAudioPlayback();
  const loaded = useAppStore(state => state.currentHistoryIndex >= 0);
  const disabled = !loaded || isProcessing;
  const PlaybackIcon = isPlaying ? Pause : Play;
  const skipStyle = 'grid size-11 place-items-center text-stone-600 enabled:hover:text-brand-blue disabled:opacity-40';

  if (metering && !loaded) return null;
  return (
    <footer aria-label="Playback" className={'transport' + (metering ? ' with-seek' : '') + (canAudition ? ' has-audition' : '')}>
      <Seek disabled={disabled} onSeek={jumpToProgress} />
      <div className="transport-controls flex items-center gap-1 sm:gap-3">
        <button aria-label={hasSelection ? "Previous selection boundary" : "Jump to start"} onClick={jumpPrevious} disabled={disabled} className={skipStyle}>
          <SkipBack size={20} fill="currentColor" />
        </button>
        <button aria-label={isPlaying ? 'Pause' : 'Play'} onClick={toggleAudioPlayback} disabled={disabled}
          className="grid size-11 place-items-center rounded-full bg-brand-blue text-white enabled:hover:bg-brand-blue-hover disabled:opacity-40">
          <PlaybackIcon size={22} className={isPlaying ? '' : 'ml-0.5'} fill="currentColor" />
        </button>
        <button aria-label={hasSelection ? "Next selection boundary" : "Jump to end"} onClick={jumpNext} disabled={disabled} className={skipStyle}>
          <SkipForward size={20} fill="currentColor" />
        </button>
        <button aria-label="Loop" aria-pressed={isLooping} onClick={toggleLoop} disabled={disabled}
          title={hasSelection ? 'Loop selected time ranges' : 'Loop entire file'}
          className="grid size-11 place-items-center rounded-lg text-stone-600 enabled:hover:bg-stone-200 aria-pressed:bg-brand-blue aria-pressed:text-white aria-pressed:enabled:hover:bg-brand-blue-hover disabled:opacity-40">
          <Repeat size={21} aria-hidden="true" />
        </button>
        <PauseModeControl />
        <SpeedControl disabled={disabled} />
      </div>
      {canAudition && <AuditionControls disabled={disabled} />}
      <PlaybackGain disabled={disabled} />
    </footer>
  );
}

function PlaybackGain({ disabled }: { disabled: boolean }) {
  const db = useAppStore(playbackDb);
  const multiple = useAppStore(s => s.recordings.length > 1);
  const match = useAppStore(s => s.loudnessMatch);
  const base = useAppStore(s => s.loudnessMatch?.gains.get(s.activeRecording));
  const linked = !!base;
  const min = linked ? Math.round((base.db + match.minTrim - .1) * 10) / 10 : muteDb;
  const max = linked ? Math.round((base.db + match.maxTrim) * 10) / 10 : maxGainDb;
  const value = db === muteDb ? min : db;
  const channels = useAppStore(s => s.audioHistory[s.currentHistoryIndex]?.audioBuffer.sourcePeaks?.channels);
  const { setVolumeDb: set, setLoudnessMatch, setMatchDialogOpen } = useAppStore.getState();
  const reset = useAppStore.getState().resetVolumeDb;
  const { dialog, open, backdrop } = useValueDialog(reset);
  const label = gainLabel(db);
  const Icon = db === muteDb ? VolumeX : linked ? Link2 : db < -6 ? Volume1 : Volume2;
  const slider = {
    ...parameterReset(reset), title: 'Double-click or double-tap to reset to 0 dB',
    type: 'range', min, max, step: .1, value, disabled: disabled || (!!match?.muted && !linked),
    'aria-valuetext': label, onChange: (e: ChangeEvent<HTMLInputElement>) => set(e.target.valueAsNumber),
  };
  return <div className="volume-control" data-boost={db > 0} data-linked={linked}
    title={linked ? 'Adjust all matched takes' : undefined}>
    <button className="volume-value" aria-haspopup="dialog" disabled={disabled}
      aria-label={'Adjust playback gain, ' + label} onClick={open}>
      <Icon size={17} aria-hidden="true"/><span>{label}</span>
    </button>
    <input {...slider} aria-label="Volume" />
    <span aria-hidden="true" className="volume-tip">{label}</span>
    <dialog className="speed-dialog gain-dialog" ref={dialog} aria-label="Playback gain"
      onClick={backdrop}>
      <div>
        <div className="flex items-center justify-between">
          <h2 className="font-bold">Playback gain</h2>
          <button className="grid size-11 place-items-center" aria-label="Close playback gain"
            onClick={() => dialog.current.close()}><X size={18}/></button>
        </div>
        <div className="gain-adjust">
          <button onClick={() => set(value - .1)} disabled={value <= min} aria-label="Lower by 0.1 dB">−</button>
          <output {...parameterReset(reset)}>{label}</output>
          <button onClick={() => set(value + .1)} disabled={value >= max || slider.disabled} aria-label="Raise by 0.1 dB">+</button>
        </div>
        <input {...slider} aria-label="Fine playback gain" />
        <div className="gain-presets">
          {match?.muted
            ? <button onClick={() => setLoudnessMatch({ ...match, muted: false })}>Unmute</button>
            : <button onClick={() => set(muteDb)}>Mute</button>}
          {linked ? <button onClick={() => setLoudnessMatch({ ...match, muted: false, trim: 0 })}>Reset match</button>
            : <button disabled={slider.disabled} onClick={() => set(0)}>Reset to 0 dB</button>}
        </div>
        {channels && <p>The numbered bars show the {channels} source channels. Playback and edits use the stereo mix.</p>}
        <p>{linked ? 'Linked playback gain. Adjusting this slider changes all matched takes equally.'
          : 'Playback only for this recording. Boosting above 0 dB can cause clipping.'}</p>
        {multiple && <button className="gain-match" aria-haspopup="dialog" onClick={() => {
          dialog.current.close();
          setMatchDialogOpen(true);
        }}>
          <AudioLines size={16} /> Match recordings{match && (match.muted ? ' · Muted' : ' · ' + (match.target + match.trim).toFixed(1) + ' LUFS')}
        </button>}
      </div>
    </dialog>
  </div>;
}

// A second click on a dialog trigger lands on the native backdrop.
// Keep the first click immediate and recognize a second in the same place.
function useValueDialog(reset: () => void) {
  const dialog = useRef<HTMLDialogElement>(null);
  const last = useRef<{ x: number; y: number; time: number }>(null);
  function open(e: MouseEvent) {
    last.current = e.detail ? { x: e.clientX, y: e.clientY, time: e.timeStamp } : null;
    dialog.current?.showModal();
  }
  function backdrop(e: MouseEvent) {
    if (e.target !== dialog.current) return;
    const prior = last.current;
    dialog.current.close();
    if (prior && e.timeStamp - prior.time < 400 && Math.hypot(e.clientX - prior.x, e.clientY - prior.y) <= 16) reset();
  }
  return { dialog, open, backdrop };
}

function AuditionControls({ disabled }: { disabled: boolean }) {
  const mode = useAppStore(state => state.audition);
  const edges = useAppStore(state => state.previewGainEdges);
  const toggle = useAppStore.getState().toggleAudition;
  return (
    <div className="audition" role="group" aria-label="Listen to selection">
      <button disabled={disabled} aria-pressed={mode === 'solo'} onClick={() => toggle('solo')}
        title={edges ? 'Hear the sound affected by gain' : 'Hear only the selected regions'}>
        <Headphones size={15} aria-hidden="true" />Solo
      </button>
      <button disabled={disabled} aria-pressed={mode === 'invert'} onClick={() => toggle('invert')}
        title="Hear everything outside the selected regions">Invert</button>
    </div>
  );
}

function SpeedControl({ disabled }: { disabled: boolean }) {
  const speed = useAppStore(state => state.speed);
  const keepPitch = useAppStore(state => state.keepPitch);
  const { setSpeed, setKeepPitch } = useAppStore.getState();
  const { dialog, open, backdrop } = useValueDialog(() => setSpeed(1));
  return <>
    <button className="speed-trigger" disabled={disabled} onClick={open}
      aria-label="Playback speed" aria-haspopup="dialog" title="Playback speed"
      aria-description={speed + '× · ' + (keepPitch ? 'Preserve pitch' : 'Pitch follows speed')}
      data-adjusted={speed !== 1}>{speed}×</button>
    <dialog ref={dialog} className="speed-dialog" aria-label="Playback speed"
      onClick={backdrop}>
      <div>
        <div className="flex items-center justify-between">
          <h2 className="font-bold">Playback speed</h2>
          <button className="grid size-11 place-items-center" aria-label="Close playback speed"
            onClick={() => dialog.current.close()}><X size={18} /></button>
        </div>
        <div className="speed-options">
          {speeds.map(value => (
            <button key={value} aria-pressed={speed === value}
              onClick={() => { setSpeed(value); dialog.current.close(); }}>{value}×</button>
          ))}
        </div>
        <label className="flex gap-2 items-center text-sm font-semibold min-h-11" {...parameterReset(() => setKeepPitch(true))}>
          <input type="checkbox" checked={keepPitch} onChange={event => setKeepPitch(event.target.checked)}
            className="size-4" />
          Preserve pitch
        </label>
        <p className="text-xs text-stone-600">Speed changes playback only. Meters and exports use the original timing and pitch.</p>
      </div>
    </dialog>
  </>;
}

function Seek({ onSeek, disabled }: { onSeek: (progress: number) => void; disabled: boolean }) {
  const range = useRef<HTMLInputElement>(null);
  const elapsed = useRef<HTMLSpanElement>(null);
  const duration = useAppStore(editorDuration);
  useEffect(() => {
    const update = () => {
      const value = useAppStore.getState().playheadProgress;
      const text = formatTime(value * duration / 100);
      if (elapsed.current.textContent !== text) {
        elapsed.current.textContent = text;
        range.current.setAttribute('aria-valuetext', text + ' of ' + formatTime(duration));
      }
      range.current.value = String(value);
    };
    update();
    return useAppStore.subscribe((state, previous) => {
      if (previous.playheadProgress !== state.playheadProgress) update();
    });
  }, [duration]);
  return (
    <div className="seek">
      <span ref={elapsed} />
      <input aria-label="Seek" ref={range} type="range" min="0" max="100" step="any" disabled={disabled}
        onChange={e => {
          onSeek(e.target.valueAsNumber);
          // Seeking outside the loop can snap back to the current value.
          e.target.value = String(useAppStore.getState().playheadProgress);
        }} />
      <span>{formatTime(duration)}</span>
    </div>
  );
}
