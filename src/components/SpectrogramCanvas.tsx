import { useEffect, useRef, useState, MouseEvent } from 'react';
import { useAppStore, SelectionArea } from '../store';
import { useAudioPlayback } from '../lib/useAudioPlayback';

export function SpectrogramCanvas() {
  const { 
    activeTool, setActiveTool, 
    brushSize,
    selections, addSelection, clearSelections, 
    undo, redo,
    isPlaying, playheadProgress,
    audioHistory, currentHistoryIndex, isProcessing
  } = useAppStore();

  const containerRef = useRef<HTMLDivElement>(null);
  const [isDrawing, setIsDrawing] = useState(false);
  const [currentSelection, setCurrentSelection] = useState<Partial<SelectionArea> | null>(null);

  const currentAudioState = currentHistoryIndex >= 0 ? audioHistory[currentHistoryIndex] : null;

  // Keyboard shortcuts for Undo/Redo & Multiple Selection Logic
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Undo: Cmd/Ctrl + Z
      if ((e.metaKey || e.ctrlKey) && e.key === 'z') {
        if (e.shiftKey) {
          redo();
        } else {
          undo();
        }
      }
      // Redo: Cmd/Ctrl + Y
      if ((e.metaKey || e.ctrlKey) && e.key === 'y') {
        redo();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [undo, redo]);

  const handleMouseDown = (e: MouseEvent<HTMLDivElement>) => {
    if (!activeTool) {
      clearSelections();
      return;
    }

    if (!containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    
    // Normalize coordinates 0..1
    const nX = (e.clientX - rect.left) / rect.width;
    const nY = (e.clientY - rect.top) / rect.height;

    if (!e.metaKey && !e.ctrlKey) {
      clearSelections();
    }

    setIsDrawing(true);
    setCurrentSelection({
      id: Date.now().toString(),
      type: activeTool,
      startX: nX,
      startY: nY,
      endX: nX,
      endY: nY,
      points: activeTool === 'lasso' || activeTool === 'brush' ? [{ x: nX, y: nY }] : undefined,
      brushSize: brushSize
    });
  };

  const handleMouseMove = (e: MouseEvent<HTMLDivElement>) => {
    if (!isDrawing || !currentSelection || !containerRef.current) return;
    
    const rect = containerRef.current.getBoundingClientRect();
    const nX = Math.max(0, Math.min((e.clientX - rect.left) / rect.width, 1));
    const nY = Math.max(0, Math.min((e.clientY - rect.top) / rect.height, 1));

    setCurrentSelection(prev => {
      if (!prev) return null;
      if (prev.type === 'lasso' || prev.type === 'brush') {
        return {
          ...prev,
          points: [...(prev.points || []), { x: nX, y: nY }],
          endX: nX,
          endY: nY
        };
      }
      return {
        ...prev,
        endX: nX,
        endY: nY
      };
    });
  };

  const handleMouseUp = () => {
    if (isDrawing && currentSelection) {
      const isClick = 
        currentSelection.startX === currentSelection.endX &&
        currentSelection.startY === currentSelection.endY &&
        (!currentSelection.points || currentSelection.points.length <= 1);
        
      if (isClick && (currentSelection.type !== 'brush')) {
        // Just a click in workspace -> deselect tool
        setActiveTool(null);
      } else {
        addSelection(currentSelection as SelectionArea);
      }
    }
    setIsDrawing(false);
    setCurrentSelection(null);
  };

  const handleMouseLeave = () => {
    if (isDrawing) {
      handleMouseUp();
    }
  };

  // Helper to render a selection box using percentages
  const renderSelectionBox = (sel: Partial<SelectionArea>) => {
    let x = Math.min(sel.startX!, sel.endX!) * 100;
    let y = Math.min(sel.startY!, sel.endY!) * 100;
    let w = Math.abs(sel.endX! - sel.startX!) * 100;
    let h = Math.abs(sel.endY! - sel.startY!) * 100;

    if (sel.type === 'time') {
      y = 0;
      h = 100;
    } else if (sel.type === 'frequency') {
      x = 0;
      w = 100;
    } else if (sel.type === 'lasso' || sel.type === 'brush') {
      if (!sel.points || sel.points.length < 2) return null;
      // SVG coordinates require pixels or explicit viewbox, we will use percentage strings
      const pointsStr = sel.points.map(p => `${p.x * 100},${p.y * 100}`).join(' ');
      
      if (sel.type === 'brush') {
        return (
          <svg className="absolute inset-0 w-full h-full pointer-events-none overflow-visible" viewBox="0 0 100 100" preserveAspectRatio="none" key={sel.id}>
             {/* scale the strokeWidth based on standard brush visual size logic */}
             <polyline points={pointsStr} fill="none" stroke="currentColor" className="text-brand-blue/40" strokeWidth={(sel.brushSize || 10) / 5} strokeLinecap="round" strokeLinejoin="round"/>
          </svg>
        );
      }
      
      return (
        <svg className="absolute inset-0 w-full h-full pointer-events-none overflow-visible" viewBox="0 0 100 100" preserveAspectRatio="none" key={sel.id}>
           <polygon points={pointsStr} fill="currentColor" stroke="currentColor" className="text-brand-blue/20 stroke-brand-blue" strokeWidth="0.5" strokeDasharray="2 2" />
        </svg>
      );
    }

    return (
      <div 
        key={sel.id}
        className="absolute border border-brand-blue bg-brand-blue/10 pointer-events-none"
        style={{ left: `${x}%`, top: `${y}%`, width: `${w}%`, height: `${h}%` }}
      >
        <div className="absolute -top-1 -left-1 w-2 h-2 bg-white border border-brand-blue"></div>
        <div className="absolute -top-1 -right-1 w-2 h-2 bg-white border border-brand-blue"></div>
        <div className="absolute -bottom-1 -left-1 w-2 h-2 bg-white border border-brand-blue"></div>
        <div className="absolute -bottom-1 -right-1 w-2 h-2 bg-white border border-brand-blue"></div>
      </div>
    );
  };

  return (
    <main 
      className="flex-1 relative bg-stone-100 overflow-hidden cursor-crosshair pb-12"
      ref={containerRef}
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
      onMouseLeave={handleMouseLeave}
    >
      <div className="absolute inset-0 w-full h-full opacity-60 mix-blend-multiply pointer-events-none" 
           style={{ backgroundImage: 'repeating-linear-gradient(0deg, transparent, transparent 19px, #e5e5e5 20px), repeating-linear-gradient(90deg, transparent, transparent 19px, #e5e5e5 20px)' }}>
      </div>
      
      {/* Real Spectrogram Visualizer */}
      {currentAudioState?.spectrogramUrl && (
         <img alt="Spectrogram" 
           className="absolute inset-0 w-full h-full object-fill opacity-80 mix-blend-darken pointer-events-none" 
           src={currentAudioState.spectrogramUrl} />
      )}
      {!currentAudioState && !isProcessing && (
         <div className="absolute inset-0 flex flex-col items-center justify-center text-stone-400 font-mono text-sm uppercase tracking-widest pointer-events-none">
            Click Upload to open an audio file
         </div>
      )}
      
      {isProcessing && (
         <div className="absolute inset-0 flex flex-col items-center justify-center bg-stone-100/50 backdrop-blur-sm z-50">
            <div className="w-8 h-8 border-4 border-brand-blue border-t-transparent rounded-full animate-spin"></div>
            <div className="mt-4 text-xs font-bold tracking-widest text-brand-blue uppercase">Processing Audio</div>
         </div>
      )}

      {/* Axis */}
      <div className="absolute left-4 top-4 bottom-4 flex flex-col justify-between text-[10px] font-mono text-stone-400 pointer-events-none select-none z-10">
        <span>20kHz</span>
        <span>10kHz</span>
        <span>5kHz</span>
        <span>1kHz</span>
        <span>0Hz</span>
      </div>
      <div className="absolute bottom-4 left-16 right-4 flex justify-between text-[10px] font-mono text-stone-400 pointer-events-none select-none z-10">
        <span>0:00</span>
        {currentAudioState ? (
           <>
            <span>{Math.floor(currentAudioState.audioBuffer!.duration / 4)}s</span>
            <span>{Math.floor(currentAudioState.audioBuffer!.duration / 2)}s</span>
            <span>{Math.floor((currentAudioState.audioBuffer!.duration * 3) / 4)}s</span>
            <span>{Math.floor(currentAudioState.audioBuffer!.duration)}s</span>
           </>
        ) : (
           <>
            <span>0:05</span>
            <span>0:10</span>
            <span>0:15</span>
            <span>0:20</span>
           </>
        )}
      </div>

      {/* Selections */}
      {selections.map(sel => renderSelectionBox(sel))}
      {isDrawing && currentSelection && renderSelectionBox(currentSelection)}

      {/* Playhead */}
      <div 
        className="absolute top-0 bottom-0 w-px bg-brand-blue z-20 shadow-[0_0_8px_rgba(0,47,167,0.4)] pointer-events-none transition-transform duration-75"
        style={{ left: `${playheadProgress}%` }}
      >
        <div className="absolute -top-3 left-1/2 -translate-x-1/2 w-0 h-0 border-l-[4px] border-r-[4px] border-t-[6px] border-l-transparent border-r-transparent border-t-brand-blue"></div>
      </div>
    </main>
  );
}
