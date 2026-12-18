import { useEffect, useRef } from 'react';
import { Headphones, Pause, Play, Repeat, SkipBack, SkipForward, Volume1, Volume2, VolumeX, X } from 'lucide-react';
import { speeds } from '../lib/dsp/playbackRate';
import { formatTime } from '../lib/spectrogramView';
import { useAppStore } from '../store';
import { useAudioPlayback, toggleAudioPlayback } from '../lib/useAudioPlayback';

export function Footer({ metering }: { metering: boolean }) {
  const isPlaying = useAppStore(state => state.isPlaying);
  const isProcessing = useAppStore(state => state.isProcessing);
  const volume = useAppStore(state => state.volume);
  const isLooping = useAppStore(state => state.isLooping);
  const hasSelection = useAppStore(state => (state.loopOverride ?? state.selections).length > 0);
  const canAudition = useAppStore(state => state.selections.length > 0);
  const { setVolume, toggleLoop } = useAppStore.getState();
  const { jumpToStart, jumpToEnd, jumpToProgress } = useAudioPlayback();
  const loaded = useAppStore(state => state.currentHistoryIndex >= 0);
  const disabled = !loaded || isProcessing;
  const PlaybackIcon = isPlaying ? Pause : Play;
  const VolumeIcon = volume === 0 ? VolumeX : volume < 50 ? Volume1 : Volume2;
  const skipStyle = 'grid size-11 place-items-center text-stone-600 enabled:hover:text-brand-blue disabled:opacity-40';

  if (metering && !loaded) return null;
  return (
    <footer aria-label="Playback" className={'transport' + (metering ? ' with-seek' : '') + (canAudition ? ' has-audition' : '')}>
      <Seek disabled={disabled} onSeek={jumpToProgress} />
      <div className="transport-controls flex items-center gap-1 sm:gap-3">
        <button aria-label="Jump to start" onClick={jumpToStart} disabled={disabled} className={skipStyle}>
          <SkipBack size={20} fill="currentColor" />
        </button>
        <button aria-label={isPlaying ? 'Pause' : 'Play'} onClick={toggleAudioPlayback} disabled={disabled}
          className="grid size-11 place-items-center rounded-full bg-brand-blue text-white enabled:hover:bg-brand-blue-hover disabled:opacity-40">
          <PlaybackIcon size={22} className={isPlaying ? '' : 'ml-0.5'} fill="currentColor" />
        </button>
        <button aria-label="Jump to end" onClick={jumpToEnd} disabled={disabled} className={skipStyle}>
          <SkipForward size={20} fill="currentColor" />
        </button>
        <button aria-label="Loop" aria-pressed={isLooping} onClick={toggleLoop} disabled={disabled}
          title={hasSelection ? 'Loop selected time ranges' : 'Loop entire file'}
          className="grid size-11 place-items-center rounded-lg text-stone-600 enabled:hover:bg-stone-200 aria-pressed:bg-brand-blue aria-pressed:text-white aria-pressed:enabled:hover:bg-brand-blue-hover disabled:opacity-40">
          <Repeat size={21} aria-hidden="true" />
        </button>
        <SpeedControl disabled={disabled} />
      </div>
      {canAudition && <AuditionControls disabled={disabled} />}
      <div className="volume-control flex items-center gap-2 min-w-0 justify-self-end text-stone-600">
        <VolumeIcon size={18} className="shrink-0" />
        <input type="range" min="0" max="100" value={volume} aria-label="Volume"
          onChange={e => setVolume(e.target.valueAsNumber)}
          className="h-11 w-24 min-w-0 accent-brand-blue" />
      </div>
    </footer>
  );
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
  const dialog = useRef<HTMLDialogElement>(null);
  const speed = useAppStore(state => state.speed);
  const keepPitch = useAppStore(state => state.keepPitch);
  const { setSpeed, setKeepPitch } = useAppStore.getState();
  return <>
    <button className="speed-trigger" disabled={disabled} onClick={() => dialog.current?.showModal()}
      aria-label="Playback speed" aria-haspopup="dialog" title="Playback speed"
      aria-description={speed + '× · ' + (keepPitch ? 'Preserve pitch' : 'Pitch follows speed')}
      data-adjusted={speed !== 1}>{speed}×</button>
    <dialog ref={dialog} className="speed-dialog" aria-label="Playback speed"
      onClick={event => { if (event.target === dialog.current) dialog.current.close(); }}>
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
        <label className="flex gap-2 items-center text-sm font-semibold min-h-11">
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
  const duration = useAppStore(s => s.audioHistory[s.currentHistoryIndex]?.duration ?? 0);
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
