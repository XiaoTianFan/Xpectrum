import { useAppStore, ToolType } from '../store';
import { cn } from '../lib/utils';
import { saveAudioToWav } from '../lib/exportAudio';
import { applyGainEdit } from '../lib/gainEditCommand';
import { detectFingerprintWatermark, embedFingerprintWatermark } from '../lib/watermarkCommand';
import { generatePrivateEmbedKeyToken } from '../lib/watermarkEngine';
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
    fingerprint,
    setFingerprintPayload,
    setFingerprintPrivateEmbedKey,
    setFingerprintPublicDetectorToken,
    setFingerprintStrength,
    setFingerprintRedundancy,
    detectionResult,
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

  const handleEmbedWatermark = async () => {
    await embedFingerprintWatermark();
  };

  const handleDetectWatermark = async () => {
    await detectFingerprintWatermark();
  };

  const handleGeneratePrivateKey = async () => {
    setProcessingWarning(null);
    setFingerprintPrivateEmbedKey(await generatePrivateEmbedKeyToken());
  };

  const hasAudio = currentHistoryIndex >= 0 && !!audioHistory[currentHistoryIndex]?.audioBuffer;
  const canRunFingerprint = hasAudio && !isProcessing && fingerprint.payload.trim().length > 0 && fingerprint.privateEmbedKey.trim().length > 0;
  const canDetectFingerprint = hasAudio && !isProcessing && fingerprint.publicDetectorToken.trim().length > 0;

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
        <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-2 pl-[8px] pr-1 mt-[0px]">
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
            <PanelSlider
              id="edit-gain"
              min={-24}
              max={24}
              step={0.1}
              value={gain}
              onChange={setGain}
              fillMode="center"
            />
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
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-2 pr-1 mt-0">
          <div className="flex flex-col gap-3">
            <div className="text-[10px] font-bold tracking-widest text-stone-500 uppercase">Embedded ID</div>
            <input
              value={fingerprint.payload}
              onChange={(event) => setFingerprintPayload(event.target.value)}
              maxLength={24}
              placeholder="PROJECT-0421-A"
              className="w-full rounded-sm border border-stone-300 bg-white px-3 py-2 text-xs text-stone-800 outline-none focus:border-brand-blue"
            />
            <div className="text-[10px] text-stone-500">{fingerprint.payload.length}/24 characters</div>
          </div>

          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="fingerprint-private-key" className="text-[10px] font-bold tracking-widest text-stone-500 uppercase">
                Private Embed Key
              </label>
              <button
                type="button"
                onClick={handleGeneratePrivateKey}
                className="text-[10px] font-bold uppercase tracking-widest text-brand-blue hover:text-brand-blue-hover"
              >
                Generate
              </button>
            </div>
            <textarea
              id="fingerprint-private-key"
              value={fingerprint.privateEmbedKey}
              onChange={(event) => setFingerprintPrivateEmbedKey(event.target.value)}
              placeholder="Required to create trusted marks"
              rows={3}
              className="w-full resize-none rounded-sm border border-stone-300 bg-white px-3 py-2 font-mono text-[11px] leading-4 text-stone-800 outline-none focus:border-brand-blue"
            />
            <div className="text-[10px] leading-4 text-stone-500">Keep this private. It creates trusted marks.</div>
          </div>

          <div className="flex flex-col gap-3">
            <div className="flex justify-between items-center">
              <label htmlFor="fingerprint-strength" className="text-[10px] uppercase font-bold tracking-widest text-stone-500">
                Strength
              </label>
              <div className="text-xs font-mono text-stone-600">{fingerprint.strength}%</div>
            </div>
            <PanelSlider
              id="fingerprint-strength"
              min="60"
              max="100"
              value={fingerprint.strength}
              onChange={setFingerprintStrength}
            />
          </div>

          <div className="flex flex-col gap-3">
            <div className="flex justify-between items-center">
              <label htmlFor="fingerprint-redundancy" className="text-[10px] uppercase font-bold tracking-widest text-stone-500">
                Redundancy
              </label>
              <div className="text-xs font-mono text-stone-600">{fingerprint.redundancy}x</div>
            </div>
            <PanelSlider
              id="fingerprint-redundancy"
              min={8}
              max={32}
              value={fingerprint.redundancy}
              onChange={setFingerprintRedundancy}
            />
          </div>

          <div className="flex flex-col gap-3">
            <label htmlFor="fingerprint-public-token" className="text-[10px] font-bold tracking-widest text-stone-500 uppercase">
              Public Detector Token
            </label>
            <textarea
              id="fingerprint-public-token"
              value={fingerprint.publicDetectorToken}
              onChange={(event) => setFingerprintPublicDetectorToken(event.target.value)}
              placeholder="Generated after a verified embed; paste here to detect"
              rows={3}
              className="w-full resize-none rounded-sm border border-stone-300 bg-white px-3 py-2 font-mono text-[11px] leading-4 text-stone-800 outline-none focus:border-brand-blue"
            />
            <div className="text-[10px] leading-4 text-stone-500">Share this token to allow detection. It cannot create trusted marks.</div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <button
              onClick={handleEmbedWatermark}
              disabled={!canRunFingerprint}
              className="text-xs bg-brand-blue border border-brand-blue text-white py-2 rounded-sm font-medium transition-colors enabled:hover:bg-brand-blue-hover disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed"
            >
              Embed
            </button>
            <button
              onClick={handleDetectWatermark}
              disabled={!canDetectFingerprint}
              className="text-xs bg-white border border-stone-400 text-stone-800 py-2 rounded-sm font-medium transition-colors enabled:hover:bg-stone-200 enabled:hover:border-stone-300 disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed"
            >
              Detect
            </button>
          </div>

          {detectionResult ? (
            <div className="border border-stone-300 bg-stone-200/50 px-3 py-3 text-xs text-stone-700">
              <div className="mb-2 flex items-center justify-between gap-2">
                <div className="text-[10px] font-bold uppercase tracking-widest text-stone-500">Result</div>
                <div className="font-mono text-[10px] uppercase text-brand-blue">{detectionResult.status}</div>
              </div>
              <div className="space-y-1.5 font-mono text-[11px] leading-4">
                <div>ID: {detectionResult.payload || '—'}</div>
                <div>Auth: {detectionResult.validAuth ? 'valid' : 'not valid'}</div>
                <div>Confidence: {Math.round(detectionResult.confidence * 100)}%</div>
                <div>BER: {detectionResult.bitErrorRate === null ? '—' : `${Math.round(detectionResult.bitErrorRate * 1000) / 10}%`}</div>
                <div>Evidence: {detectionResult.detectedBits}/{detectionResult.totalBits}</div>
              </div>
              <div className="mt-2 text-[11px] leading-4 text-stone-600">{detectionResult.message}</div>
            </div>
          ) : null}
        </div>
      )}

      <button 
        onClick={handleSave}
        className="shrink-0 w-full bg-brand-blue text-white py-3 font-bold tracking-widest text-xs uppercase hover:bg-brand-blue-hover transition-colors active:scale-95 duration-150 cursor-pointer disabled:opacity-50"
        disabled={currentHistoryIndex < 0 || isProcessing || isSaving}
      >
        {isProcessing ? 'Processing' : isSaving ? 'Saving' : 'Save Audio'}
      </button>
    </aside>
  );
}

function PanelSlider({
  id,
  min,
  max,
  step,
  value,
  onChange,
  fillMode = 'start',
}: {
  id: string;
  min: number | string;
  max: number | string;
  step?: number;
  value: number;
  onChange: (value: number) => void;
  fillMode?: 'start' | 'center';
}) {
  const numericMin = Number(min);
  const numericMax = Number(max);
  const percent = getRangePercent(value, numericMin, numericMax);
  const fillStyle = fillMode === 'center'
    ? {
        left: percent < 50 ? `${percent}%` : '50%',
        right: percent > 50 ? `${100 - percent}%` : '50%',
      }
    : {
        left: 0,
        right: `${100 - percent}%`,
      };

  return (
    <div className="relative flex h-6 w-full items-center group">
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
        className="absolute inset-0 z-10 h-full w-full cursor-ew-resize opacity-0"
      />
      <div className="relative h-2 w-full rounded-full bg-stone-300 pointer-events-none">
        <div className="absolute h-full rounded-full bg-brand-blue" style={fillStyle} />
        <div
          className="absolute top-1/2 h-3.5 w-1.5 -translate-x-1/2 -translate-y-1/2 rounded-sm bg-brand-blue shadow-sm transition-colors"
          style={{ left: `${percent}%` }}
        />
      </div>
    </div>
  );
}

function getRangePercent(value: number, min: number, max: number) {
  if (!Number.isFinite(value) || !Number.isFinite(min) || !Number.isFinite(max) || max <= min) return 0;
  return Math.max(0, Math.min(100, ((value - min) / (max - min)) * 100));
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
