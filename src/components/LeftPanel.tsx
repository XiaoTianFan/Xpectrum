import { useAppStore, ToolType } from '../store';
import { cn } from '../lib/utils';
import { saveAudioToWav } from '../lib/exportAudio';
import { applyGainEdit } from '../lib/gainEditCommand';
import { useState } from 'react';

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
    isProcessing,
    processingWarning,
    setProcessingWarning,
  } = useAppStore();
  const [isSaving, setIsSaving] = useState(false);

  const handleApply = async () => {
    await applyGainEdit({ selections: [...selections], gainDb: gain, channelStrategy: 'all', preserveSelections: true });
  };

  const handleSave = async () => {
    if (currentHistoryIndex < 0) {
      setProcessingWarning('No audio loaded to save.');
      return;
    }

    if (isProcessing || isSaving) return;

    setIsSaving(true);
    try {
      const result = await saveAudioToWav(audioHistory[currentHistoryIndex]);
      if (!result.ok) {
        setProcessingWarning(result.error || 'Failed to save audio. Please try again.');
        return;
      }

      setProcessingWarning(null);
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <aside className="bg-surface-panel font-epilogue text-sm tracking-wide left-0 h-full w-[clamp(280px,25vw,360px)] border-r border-surface-border flex flex-col pt-[32px] pb-4 ml-[0px] px-4 gap-4 shrink-0 z-10 relative">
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
            </div>
          </div>
          
          {/* Brush Size Toggle */}
          {activeTool === 'brush' && (
            <div className="flex flex-col gap-3 p-3 bg-stone-200/50 border border-stone-300 rounded-sm">
              <div className="flex justify-between items-center">
                <label htmlFor="edit-brush-size" className="text-[10px] font-bold tracking-widest text-stone-500 uppercase">
                  Brush Size
                </label>
                <div className="text-xs font-mono text-stone-600">{brushSize}px</div>
              </div>
              <input
                id="edit-brush-size"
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
              <label htmlFor="edit-gain" className="text-[10px] uppercase font-bold tracking-widest text-stone-500">
                Gain
              </label>
              <div className="text-xs font-mono text-stone-600">{gain > 0 ? `+${gain.toFixed(1)}` : gain.toFixed(1)} dB</div>
            </div>
            <div className="relative w-full h-2 bg-stone-300 rounded-full flex items-center group">
              {/* slider track */}
              <input
                id="edit-gain"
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
                disabled={selections.length === 0 || gain === 0 || isProcessing}
                className="mt-2 text-xs bg-white border border-stone-400 text-stone-800 py-1.5 rounded-sm font-medium transition-colors enabled:hover:bg-stone-200 enabled:hover:border-stone-300 enabled:hover:text-stone-700 disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed"
              >
                Apply Gain
              </button>
            )}
            {processingWarning ? (
              <div className="mt-2 border border-amber-300 bg-amber-50 px-2 py-2 text-[11px] leading-4 text-amber-800">
                {processingWarning}
              </div>
            ) : null}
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
        className="mt-auto w-full bg-brand-blue text-white py-3 font-bold tracking-widest text-xs uppercase hover:bg-brand-blue-hover transition-colors active:scale-95 duration-150 cursor-pointer disabled:opacity-50"
        disabled={currentHistoryIndex < 0 || isProcessing || isSaving}
      >
        {isProcessing ? 'Processing' : isSaving ? 'Saving' : 'Save Audio'}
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
