import { useAppStore } from '../store';
import { useAudioPlayback } from '../lib/useAudioPlayback';

export function Footer() {
  const { audioHistory, currentHistoryIndex, isPlaying, isProcessing, togglePlayback, volume, setVolume } = useAppStore();
  const { jumpToStart, jumpToEnd } = useAudioPlayback();
  const hasAudio = currentHistoryIndex >= 0 && !!audioHistory[currentHistoryIndex]?.audioBuffer;
  const transportDisabled = !hasAudio || isProcessing;

  return (
    <footer className="bg-surface-main font-epilogue font-medium w-full border-t border-surface-border flex justify-between items-center px-8 h-16 z-50 shrink-0 relative">
      <div className="text-stone-400 uppercase text-[10px] tracking-[0.2em]">Xpectrum v1.0</div>
      
      <div className="flex items-center gap-8 absolute left-1/2 -translate-x-1/2">
        <div className="flex items-center gap-6">
          {/* Jump to start */}
          <button onClick={jumpToStart} disabled={transportDisabled} className="text-stone-400 enabled:hover:text-brand-blue disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer flex items-center justify-center transition-colors">
            <span
              className="material-symbols-outlined leading-none"
              style={{ fontVariationSettings: '"FILL" 1', fontSize: 28 }}
            >
              skip_previous
            </span>
          </button>
          
          <div className="flex items-center gap-4 border-l border-r border-stone-300 px-4">
            {/* Play/Pause */}
            <button 
              onClick={togglePlayback}
              disabled={transportDisabled}
              className="text-brand-blue enabled:hover:text-brand-blue-hover disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer flex items-center justify-center transition-colors"
            >
              <span
                className="material-symbols-outlined leading-none"
                style={{ fontVariationSettings: '"FILL" 1', fontSize: 36 }}
              >
                {isPlaying ? 'pause' : 'play_arrow'}
              </span>
            </button>
          </div>

          {/* Jump to end */}
          <button onClick={jumpToEnd} disabled={transportDisabled} className="text-stone-400 enabled:hover:text-brand-blue disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer flex items-center justify-center transition-colors">
            <span
              className="material-symbols-outlined leading-none"
              style={{ fontVariationSettings: '"FILL" 1', fontSize: 28 }}
            >
              skip_next
            </span>
          </button>
        </div>
      </div>
      
      {/* Volume */}
      <div className="flex items-center gap-3 w-48 justify-end group">
        <span className="material-symbols-outlined text-stone-400 leading-none select-none" style={{ fontSize: 16 }}>
          {volume === 0 ? 'volume_off' : volume < 50 ? 'volume_down' : 'volume_up'}
        </span>
        <div className="w-24 h-6 relative flex items-center cursor-ew-resize">
          <input
            type="range"
            min="0"
            max="100"
            value={volume}
            onChange={e => setVolume(parseInt(e.target.value))}
            aria-label="Volume"
            className="absolute inset-0 w-full h-full opacity-0 z-10 cursor-ew-resize"
          />
          <div className="w-full h-0.5 bg-stone-300 relative rounded-full pointer-events-none">
            <div 
              className="absolute left-0 h-full bg-stone-500 rounded-full"
              style={{ width: `${volume}%` }}
            />
            {/* Custom weighted line thumb */}
            <div 
              className="absolute w-1.5 h-3.5 bg-stone-500 rounded-sm top-1/2 -translate-y-1/2 -translate-x-1/2 shadow-sm pointer-events-none group-hover:bg-brand-blue transition-colors"
              style={{ left: `${volume}%` }}
            />
          </div>
        </div>
      </div>
    </footer>
  );
}
