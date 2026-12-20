import { FindSimilar } from './FindSimilar';
import { HistoryButtons } from './EditorHistory';
import { PickRegion } from './RegionPlacement';
import { parameterReset } from './parameterReset';
import { TrackTools } from './processors/TrackTools';
import { selectionTool, useAppStore } from '../store';
import { cn } from '../lib/utils';
import { ExportDialog } from './ExportDialog';
import { applyGainEdit } from '../lib/gainEditCommand';
import { detectFingerprintWatermark, embedFingerprintWatermark } from '../lib/watermarkCommand';
import { generatePrivateEmbedKeyToken } from '../lib/watermarkEngine';
import { useLayoutEffect, useRef, useState } from 'react';
import { ChartNoAxesCombined, Fingerprint, Pencil, SquarePlus, X } from 'lucide-react';
import { DownloadResult } from './analysis/DownloadResult';
import { AnalysisPanel } from './analysis/AnalysisPanel';
import { tools } from './MobileToolbar';

const selectionAction = "text-xs bg-white border border-stone-400 text-stone-800 py-1.5 rounded-sm font-medium transition-colors enabled:hover:bg-stone-200 enabled:hover:border-stone-300 enabled:hover:text-stone-700 enabled:cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed";

export function LeftPanel({ open, onClose }: { open: boolean; onClose: () => void }) {
  const defaults = useAppStore.getInitialState();
  const activeTab = useAppStore(state => state.activeTab);
  const searching = useAppStore(s=>s.findingSimilar);
  const processor = useAppStore(s => s.processorPanel);
  const editMode = useAppStore(state => state.editMode);
  const hardness = useAppStore(state => state.hardness);
  const inverted = useAppStore(state => state.selectionInverted);
  const gainPreview = useAppStore(state => state.previewGainEdges);
  const gain = useAppStore(state => state.gain);
  const waveformOnly = useAppStore(state => state.blend === 100);
  const activeTool = useAppStore(selectionTool);
  const brushSize = useAppStore(state => state.brushSize);
  const selections = useAppStore(state => state.selections);
  const video = useAppStore(state => state.video);
  const sharedLoop = useAppStore(state => state.loopOverride);
  const adding = useAppStore(state => state.addingSelection);
  const audioHistory = useAppStore(state => state.audioHistory);
  const currentHistoryIndex = useAppStore(state => state.currentHistoryIndex);
  const isProcessing = useAppStore(state => state.isProcessing);
  const fingerprint = useAppStore(state => state.fingerprint);
  const detectionResult = useAppStore(state => state.detectionResult);
  const {
    setActiveTab,
    setEditMode,
    setGain,
    setHardness,
    setActiveTool,
    toggleAddSelection,
    clearSelections,
    setBrushSize,
    setProcessingWarning,
    setFingerprintPayload,
    setFingerprintPrivateEmbedKey,
    setFingerprintPublicDetectorToken,
    setFingerprintStrength,
    setFingerprintRedundancy,
  } = useAppStore.getState();
  const panel = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (!processor && !searching) return;
    panel.current.scrollTop = 0;
    panel.current.querySelector('.edit-tools')?.scrollTo(0, 0);
  }, [processor, searching, open]);
  const [exporting, setExporting] = useState(false);

  const handleApply = async () => {
    await applyGainEdit({ selections: [...selections], gainDb: gain, channelStrategy: 'all', preserveSelections: true, inverted });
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
    <aside id="tools-panel" ref={panel} className={cn(
      "absolute inset-y-0 left-0 w-full max-w-96 z-40 bg-surface-panel font-epilogue text-sm tracking-wide border-r border-surface-border flex-col p-3 gap-3 shrink-0 overflow-y-auto overscroll-contain",
      "lg:flex lg:relative lg:w-[clamp(280px,25vw,360px)] lg:pt-6 lg:px-4 lg:gap-4",
      open ? "flex" : "hidden",
    )}>
      <div className="panel-heading flex items-center gap-1 px-2">
        <div className="mr-auto text-brand-blue font-black text-xs uppercase tracking-widest">Tools</div>
        <HistoryButtons />
        <button aria-label="Close panel" className="grid w-11 place-items-center lg:hidden" onClick={onClose}><X size={20} /></button>
      </div>

      {/* Tabs */}
      <div className="editor-tabs grid grid-cols-2 shrink-0 gap-1 rounded-sm w-full">
        <button
          aria-pressed={activeTab === 'edit'} onClick={() => setActiveTab('edit')}
          className={cn(
            "rounded-sm px-2 py-1.5 flex items-center gap-2 flex-1 justify-center active:scale-95 duration-150 cursor-pointer",
            activeTab === 'edit' ? "bg-brand-blue text-white" : "text-stone-600 hover:bg-stone-300"
          )}
        >
          <Pencil size={18} />
          Edit
        </button>
        <button aria-pressed={activeTab === 'analysis'} onClick={() => setActiveTab('analysis')}>
          <ChartNoAxesCombined size={18} />Analysis
        </button>
        <button aria-pressed={activeTab === 'fingerprint'} style={{ gridColumn: '1/-1' }}
          onClick={() => setActiveTab('fingerprint')}
          className={cn(
            "rounded-sm px-2 py-1.5 flex items-center gap-2 flex-1 justify-center active:scale-95 duration-150 cursor-pointer",
            activeTab === 'fingerprint' ? "bg-brand-blue text-white" : "text-stone-600 hover:bg-stone-300"
          )}
        >
          <Fingerprint size={18} />
          Fingerprint
        </button>
      </div>

      {activeTab === 'analysis' && <AnalysisPanel audio={audioHistory[currentHistoryIndex]} />}
      {/* Edit Tab Content */}
      {activeTab === 'edit' && (
        <div className="edit-tools flex shrink-0 lg:min-h-0 lg:flex-1 flex-col gap-5 lg:overflow-y-auto px-2 pl-[8px] pr-1 mt-[0px]">
          {searching ? <FindSimilar close={onClose}/> : <TrackTools close={onClose} />}
          {!processor && !searching && <>
          <div className="hidden lg:flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <span className="text-[10px] uppercase font-bold tracking-widest text-stone-500">Selection</span>
              <button aria-label="Invert selection" aria-pressed={inverted} onClick={useAppStore.getState().invertSelection}
                disabled={!selections.length || isProcessing} title="Swap the selection and its surroundings for gain and Solo"
                className="ml-auto h-9 px-2 -my-2 rounded-sm text-xs text-brand-blue font-semibold disabled:text-stone-400 aria-pressed:bg-brand-blue aria-pressed:text-white">Invert</button>
              <button aria-label="Clear selection" onClick={clearSelections} disabled={(!selections.length && !sharedLoop?.length) || isProcessing}
                className="h-11 min-w-11 -my-2 text-right text-xs text-brand-blue font-semibold disabled:text-stone-400">Clear</button>
            </div>
            <div className="grid grid-cols-2 gap-2">
              {tools.map(({ tool, Icon, label }) => (
                <button key={tool} aria-pressed={activeTool === tool}
                  disabled={waveformOnly && tool !== 'time'}
                  title={waveformOnly && tool !== 'time' ? 'Show the spectrogram to select frequencies' : undefined}
                  onClick={() => setActiveTool(tool === activeTool ? null : tool)}
                  className={cn(
                    "flex flex-col items-center justify-center p-3 rounded-sm gap-1 border transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-default",
                    activeTool === tool
                      ? "bg-white border-brand-blue text-brand-blue shadow-sm"
                      : "border-stone-300 text-stone-600 hover:bg-white hover:border-stone-400"
                  )}>
                  <Icon size={20} />
                  <span className="text-[10px] font-medium">{label}</span>
                </button>
              ))}
              <button aria-label="Add to selection" aria-pressed={adding} disabled={!hasAudio || editMode !== 'manual' || isProcessing}
                title="Keep existing regions when drawing another" onClick={toggleAddSelection}
                className="flex flex-col items-center justify-center p-3 rounded-sm gap-1 border border-dashed border-stone-400 text-stone-600 aria-pressed:border-brand-blue aria-pressed:bg-brand-blue aria-pressed:text-white disabled:opacity-40">
                <SquarePlus size={20} />
                <span className="text-[10px] font-medium">Add to selection</span>
              </button>
            </div>
          </div>

          <button disabled={!hasAudio || !selections.length || isProcessing}
            onClick={()=>useAppStore.getState().setFindingSimilar(true)}
            className={cn(selectionAction,"-mt-3")}>
            Find Similar
          </button>

          {/* Brush Size Toggle */}
          {activeTool === 'brush' && (
            <div {...parameterReset(() => setBrushSize(defaults.brushSize))} className="flex flex-col gap-3 p-3 bg-stone-200/50 border border-stone-300 rounded-sm">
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
            <div className="flex rounded-sm overflow-hidden border border-stone-300" {...parameterReset(() => setEditMode(defaults.editMode))}>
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
            <div className="flex flex-col gap-2" title="Double-click or double-tap to reset" {...parameterReset(() => setGain(defaults.gain))}>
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
            </div>
            <div className="flex flex-col gap-2" title="Double-click or double-tap to reset" {...parameterReset(() => setHardness(defaults.hardness))}>
              <div className="flex justify-between items-center mt-2">
                <label htmlFor="edge-hardness" className="text-[10px] uppercase font-bold tracking-widest text-stone-500">
                  Edge hardness
                </label>
                <span className="text-xs font-mono text-stone-600">{hardness}%</span>
              </div>
              <PanelSlider id="edge-hardness" min={0} max={100} value={hardness} onChange={setHardness} />
            </div>
            <div className="flex items-center justify-between text-[11px] text-stone-500 -mt-1">
              <span>Soft</span>
              {!!selections.length && (
                <label className="flex items-center gap-1.5 min-h-7 text-xs font-normal cursor-pointer text-stone-700"
                  {...parameterReset(() => useAppStore.getState().setPreviewGainEdges(false))}
                  title="Show the gain mask. Solo and Invert use these edges when listening.">
                  <input type="checkbox" className="size-4 accent-brand-blue" checked={gainPreview}
                    onChange={e => useAppStore.getState().setPreviewGainEdges(e.target.checked)} />
                  Preview gain edges
                </label>
              )}
              <span>Hard</span>
            </div>
            {editMode === 'manual' && (
              <button 
                onClick={handleApply}
                disabled={selections.length === 0 || gain === 0 || isProcessing}
                className={cn(selectionAction, "mt-2")}
              >
                Apply Gain
              </button>
            )}
          </div>
          {hasAudio && editMode === 'manual' && <PickRegion />}
          </>}
        </div>
      )}

      {/* Fingerprint Tab Content */}
      {activeTab === 'fingerprint' && (
        <div className="flex shrink-0 lg:min-h-0 lg:flex-1 flex-col gap-4 lg:overflow-y-auto px-2 pr-1 mt-0">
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
            <div className="flex flex-col gap-2" title="Double-click or double-tap to reset" {...parameterReset(() => setFingerprintStrength(defaults.fingerprint.strength))}>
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
          </div>

          <div className="flex flex-col gap-3">
            <div className="flex flex-col gap-2" title="Double-click or double-tap to reset" {...parameterReset(() => setFingerprintRedundancy(defaults.fingerprint.redundancy))}>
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

      {activeTab === 'analysis' ? (
        <DownloadResult audio={audioHistory[currentHistoryIndex]} disabled={isProcessing} />
      ) : <button onClick={() => setExporting(true)} aria-haspopup="dialog"
        className="shrink-0 bg-brand-blue text-white py-3 font-bold tracking-widest text-xs uppercase hover:bg-brand-blue-hover disabled:opacity-50 rounded-sm"
        disabled={!hasAudio || isProcessing}>
        {isProcessing ? 'Processing' : 'Export'}
      </button>}
      {exporting && hasAudio && <ExportDialog video={video} audio={audioHistory[currentHistoryIndex]}
        selections={selections.length ? selections : sharedLoop ?? selections} close={() => setExporting(false)} />}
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
    <div className="relative flex h-11 lg:h-6 w-full items-center group">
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
