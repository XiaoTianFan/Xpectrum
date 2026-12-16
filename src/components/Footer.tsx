import { Pause, Play, SkipBack, SkipForward, Volume1, Volume2, VolumeX } from 'lucide-react';
import { useAppStore } from '../store';
import { useAudioPlayback, toggleAudioPlayback } from '../lib/useAudioPlayback';

export function Footer() {
  const isPlaying = useAppStore(state => state.isPlaying);
  const isProcessing = useAppStore(state => state.isProcessing);
  const volume = useAppStore(state => state.volume);
  const { setVolume } = useAppStore.getState();
  const { jumpToStart, jumpToEnd } = useAudioPlayback();
  const loaded = useAppStore(state => state.currentHistoryIndex >= 0);
  const disabled = !loaded || isProcessing;
  const PlaybackIcon = isPlaying ? Pause : Play;
  const VolumeIcon = volume === 0 ? VolumeX : volume < 50 ? Volume1 : Volume2;
  const skipStyle = 'grid size-11 place-items-center text-stone-600 enabled:hover:text-brand-blue disabled:opacity-40';

  return (
    <footer aria-label="Playback" className="bg-surface-main border-t border-surface-border flex items-center justify-between gap-3 px-3 h-15 sm:grid sm:grid-cols-[1fr_auto_1fr] lg:px-8 lg:h-16 shrink-0">
      <div className="hidden sm:block text-stone-400 uppercase text-[10px] tracking-[0.2em]">Xpectrum v1.0</div>
      <div className="flex items-center gap-1 sm:gap-4">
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
      </div>
      <div className="flex items-center gap-2 min-w-0 justify-self-end text-stone-600">
        <VolumeIcon size={18} className="shrink-0" />
        <input type="range" min="0" max="100" value={volume} aria-label="Volume"
          onChange={e => setVolume(e.target.valueAsNumber)}
          className="h-11 w-24 min-w-0 accent-brand-blue" />
      </div>
    </footer>
  );
}
