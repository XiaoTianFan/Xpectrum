import { useAppStore, ToolType, SelectionArea } from '../store';
import { cn } from '../lib/utils';
import { useState, useEffect, useRef } from 'react';
import { applyEditsToSTFT, buildAudioBufferFromSTFT, processAudioToSpectrogram } from '../lib/audioEngine';
import { saveAudioToWav } from '../lib/exportAudio';

export function LeftPanel() {
  const {
    activeTab,
    setActiveTab,
    editMode,
    setEditMode,
    gain,
    setGain,
    activeTool,
    setActiveTool,
    brushSize,
    setBrushSize,
    selections,
    audioHistory,
    currentHistoryIndex,
    pushAudioHistory,
    setIsProcessing,
    clearSelections
  } = useAppStore();

  const isApplyingRef = useRef(false);

  const handleApply = async () => {
    if (selections.length > 0 && currentHistoryIndex >= 0 && !isApplyingRef.current) {
      isApplyingRef.current = true;
      const currentState = audioHistory[currentHistoryIndex];
      // Keep a reference to the selections we're applying
      const selectionsToApply = [...selections];
      
      if (!currentState.stftReal || !currentState.stftImag) {
        isApplyingRef.current = false;
        return;
      }
      
      setIsProcessing(true);
      setTimeout(async () => {
        try {
          const appliedSelections = selectionsToApply.map(s => ({ ...s, gain }));
          const { newReal, newImag } = applyEditsToSTFT(
            currentState.stftReal!, 
            currentState.stftImag!, 
            appliedSelections,
            currentState.frames,
            currentState.bins
          );
          
          const audioCtx = new AudioContext(); // Use new context for render
          const newAudioBuffer = buildAudioBufferFromSTFT(
            audioCtx, 
            newReal, 
            newImag, 
            currentState.audioBuffer!.duration,
            currentState.audioBuffer!.sampleRate
          );
          
          const newSpectrogram = await processAudioToSpectrogram(newAudioBuffer);
          
          pushAudioHistory({
            audioBuffer: newAudioBuffer,
            spectrogramUrl: newSpectrogram.imageUrl,
            frames: newSpectrogram.frames,
            bins: newSpectrogram.bins,
            stftReal: newSpectrogram.stftReal,
            stftImag: newSpectrogram.stftImag
          });
          
          if (editMode === 'instant') {
            clearSelections();
          }
          
        } catch (err) {
          console.error("Failed to apply gain:", err);
          alert("Error applying gain.");
        } finally {
          setIsProcessing(false);
          isApplyingRef.current = false;
        }
      }, 50); // Small timeout to allow UI to render spinner/processing state
    }
  };

  useEffect(() => {
    if (editMode === 'instant' && selections.length > 0 && !isApplyingRef.current && gain !== 0) {
      handleApply();
    }
  }, [selections, editMode]); // Intentionally omitting gain to not trigger on gain slide, wait you might want it to trigger on gain slide in instant mode? No, wait, if you release mouse in instant mode it commits.

  const handleSave = () => {
    if (currentHistoryIndex >= 0) {
      saveAudioToWav(audioHistory[currentHistoryIndex]);
    } else {
      alert("No audio loaded to save.");
    }
  };

  return (
    <aside className="bg-surface-panel font-epilogue text-sm tracking-wide left-0 h-full w-[25vw] border-r border-surface-border flex flex-col pt-[32px] pb-[32px] ml-[0px] px-4 gap-4 shrink-0 z-10 relative">
      <div className="text-brand-blue font-black text-xs uppercase tracking-widest px-2">Tools</div>

      {/* Tabs */}
      <div className="flex bg-stone-200 p-1 pt-[4px] pb-[4px] rounded-sm w-full">
        <button
          onClick={() => setActiveTab('edit')}
          className={cn(
            "rounded-sm px-4 py-1.5 flex items-center gap-2 flex-1 justify-center active:scale-95 duration-150 cursor-pointer",
            activeTab === 'edit' ? "bg-brand-blue text-white" : "text-stone-600 hover:bg-stone-300"
          )}
        >
          <span className="material-symbols-outlined text-[18px]">edit</span>
          Edit
        </button>
        <button
          onClick={() => setActiveTab('fingerprint')}
          className={cn(
            "rounded-sm px-4 py-1.5 flex items-center gap-2 flex-1 justify-center active:scale-95 duration-150 cursor-pointer",
            activeTab === 'fingerprint' ? "bg-brand-blue text-white" : "text-stone-600 hover:bg-stone-300"
          )}
        >
          <span className="material-symbols-outlined text-[18px]">fingerprint</span>
          Fingerprint
        </button>
      </div>

      {/* Edit Tab Content */}
      {activeTab === 'edit' && (
        <div className="flex flex-col gap-5 px-2 pl-[8px] mt-[0px] flex-1 overflow-y-auto">
          {/* Selection Tools */}
          <div className="flex flex-col gap-2">
            <div className="text-[10px] uppercase font-bold tracking-widest text-stone-500">Selection</div>
            <div className="grid grid-cols-2 gap-2">
              <ToolButton tool="rectangle" icon="rectangle" label="Rectangle" activeTool={activeTool} onSelect={setActiveTool} />
              <ToolButton tool="time" icon="schedule" label="Time" activeTool={activeTool} onSelect={setActiveTool} />
              <ToolButton tool="frequency" icon="water" label="Frequency" activeTool={activeTool} onSelect={setActiveTool} />
              <ToolButton tool="lasso" icon="gesture" label="Lasso" activeTool={activeTool} onSelect={setActiveTool} />
              <ToolButton tool="brush" icon="brush" label="Brush" activeTool={activeTool} onSelect={setActiveTool} />
              <button className="bg-transparent border border-stone-300 text-stone-600 flex flex-col items-center justify-center p-3 rounded-sm gap-1 hover:bg-white hover:border-stone-400 transition-colors opacity-50 cursor-not-allowed">
                <span className="material-symbols-outlined text-[20px]">ink_eraser</span>
                <span className="text-[10px] font-medium">Eraser</span>
              </button>
            </div>
          </div>
          
          {/* Brush Size Toggle */}
          {activeTool === 'brush' && (
            <div className="flex flex-col gap-3 p-3 bg-stone-200/50 border border-stone-300 rounded-sm">
              <div className="flex justify-between items-center">
                <div className="text-[10px] font-bold tracking-widest text-stone-500 uppercase">Brush Size</div>
                <div className="text-xs font-mono text-stone-600">{brushSize}px</div>
              </div>
              <input 
                type="range"
                min="1"
                max="50"
                value={brushSize}
                onChange={(e) => setBrushSize(parseInt(e.target.value))}
                className="w-full cursor-ew-resize accent-brand-blue"
              />
              <div className="flex justify-center h-12 items-center">
                 <div 
                   className="bg-brand-blue rounded-full opacity-50"
                   style={{ width: brushSize, height: brushSize }}
                 />
              </div>
            </div>
          )}

          {/* Mode Toggle */}
          <div className="flex flex-col gap-2 mt-[0px]">
            <div className="text-[10px] uppercase font-bold tracking-widest text-stone-500">Mode</div>
            <div className="flex rounded-sm overflow-hidden border border-stone-300">
              <button
                onClick={() => setEditMode('manual')}
                className={cn(
                  "flex-1 text-xs py-2 pt-[8px] font-medium cursor-pointer",
                  editMode === 'manual' ? "bg-white text-stone-800" : "bg-stone-100 text-stone-400 hover:bg-stone-50"
                )}
              >
                Manual
              </button>
              <button
                onClick={() => setEditMode('instant')}
                className={cn(
                  "flex-1 text-xs py-2 pt-[8px] font-medium cursor-pointer",
                  editMode === 'instant' ? "bg-white text-stone-800" : "bg-stone-100 text-stone-400 hover:bg-stone-50"
                )}
              >
                Instant
              </button>
            </div>
          </div>

          {/* Gain Slider */}
          <div className="flex flex-col gap-2">
            <div className="flex justify-between items-center">
              <div className="text-[10px] uppercase font-bold tracking-widest text-stone-500">Gain</div>
              <div className="text-xs font-mono text-stone-600">{gain > 0 ? `+${gain.toFixed(1)}` : gain.toFixed(1)} dB</div>
            </div>
            <div className="relative w-full h-2 bg-stone-300 rounded-full flex items-center group">
              {/* slider track */}
              <input 
                type="range"
                min="-24"
                max="24"
                step="0.1"
                value={gain}
                onChange={(e) => setGain(parseFloat(e.target.value))}
                className="absolute inset-0 w-full h-full opacity-0 cursor-ew-resize z-10 border-solid"
              />
              <div 
                className="absolute h-full bg-brand-blue rounded-full pointer-events-none"
                style={{ 
                  left: gain < 0 ? `${(gain + 24) / 48 * 100}%` : '50%',
                  right: gain > 0 ? `${100 - ((gain + 24) / 48 * 100)}%` : '50%'
                }}
              />
              <div 
                className="absolute w-1.5 h-3.5 bg-brand-blue rounded-sm shadow-sm pointer-events-none -translate-x-1/2"
                style={{ left: `${(gain + 24) / 48 * 100}%` }}
              />
            </div>
            {editMode === 'manual' && (
              <button 
                onClick={handleApply}
                disabled={selections.length === 0}
                className="mt-2 text-xs bg-stone-200 enabled:hover:bg-stone-300 text-stone-800 py-1.5 rounded-sm font-medium transition-colors disabled:opacity-50 cursor-pointer"
              >
                Apply Gain
              </button>
            )}
          </div>
        </div>
      )}

      {/* Fingerprint Tab Content */}
      {activeTab === 'fingerprint' && (
        <div className="flex flex-col gap-8 px-2 flex-1 mt-4">
           <div className="text-[10px] font-bold tracking-widest text-stone-500 uppercase">Watermark Settings</div>
           <div className="p-4 border border-stone-300 rounded-sm text-xs text-stone-500 bg-stone-200/50 text-center">
             Fingerprint functionality parameters will be loaded here.
           </div>
        </div>
      )}

      <button 
        onClick={handleSave}
        className="mt-auto mb-[26px] w-full bg-brand-blue text-white py-3 font-bold tracking-widest text-xs uppercase hover:bg-brand-blue-hover transition-colors active:scale-95 duration-150 cursor-pointer disabled:opacity-50"
        disabled={currentHistoryIndex < 0}
      >
        Save Audio
      </button>
    </aside>
  );
}

function ToolButton({ tool, icon, label, activeTool, onSelect }: { tool: ToolType, icon: string, label: string, activeTool: ToolType, onSelect: (t: ToolType) => void }) {
  const isActive = activeTool === tool;
  return (
    <button
      onClick={() => onSelect(tool === activeTool ? null : tool)} // toggle off if clicked again
      className={cn(
        "flex flex-col items-center justify-center p-3 rounded-sm gap-1 transition-colors cursor-pointer",
        isActive 
          ? "bg-white border border-brand-blue text-brand-blue shadow-sm" 
          : "bg-transparent border border-stone-300 text-stone-600 hover:bg-white hover:border-stone-400"
      )}
    >
      <span className="material-symbols-outlined text-[20px]">{icon}</span>
      <span className="text-[10px] font-medium">{label}</span>
    </button>
  );
}
