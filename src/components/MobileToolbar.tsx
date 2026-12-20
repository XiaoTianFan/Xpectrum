import { levelLimits } from '../lib/analysis/levelOverlay';
import { timeline } from '../lib/processors/warp';
import { useEffect } from 'react';
import { PickRegion, PlacementBar } from './RegionPlacement';
import { usePlacement } from '../lib/placement';
import { currentTool, deletePoint, setStretchMode, useTimeline } from './processors/TimeLayer';
import { Trash2, Brush, Lasso, MoveHorizontal, MoveVertical, SlidersHorizontal, SquareDashed, SquarePlus } from 'lucide-react';
import { selectionTool, useAppStore } from '../store';
import { getViewSpan, isSpectrogramViewZoomed } from '../lib/spectrogramView';
import { cn } from '../lib/utils';

export const tools = [
  { tool: 'rectangle', Icon: SquareDashed, label: 'Rectangle', short: 'Box' },
  { tool: 'time', Icon: MoveHorizontal, label: 'Time' },
  { tool: 'frequency', Icon: MoveVertical, label: 'Frequency', short: 'Freq' },
  { tool: 'lasso', Icon: Lasso, label: 'Lasso' },
  { tool: 'brush', Icon: Brush, label: 'Brush' },
] as const;

export function MobileToolbar({ open, setOpen }: { open: boolean; setOpen: (open: boolean) => void }) {
  const waveformOnly = useAppStore(s => s.blend === 100);
  const placing = usePlacement(s => !!s.draft);
  const activeTool = useAppStore(state => state.activeTab === 'analysis' ? null :
    selectionTool(state));
  const setActiveTool = useAppStore(state => state.setActiveTool);
  const tool=useAppStore(currentTool);
  useEffect(() => {
    if (placing && open) setOpen(false);
  }, [placing, open, setOpen]);
  if (placing) return <PlacementBar mobile />;
  if (tool) return open
    ? <div className="shrink-0 border-b border-surface-border lg:hidden"><GestureHelp open timeline /></div>
    : <MobileTimeline tool={tool} parameters={()=>setOpen(true)}/>;
  const style = 'flex flex-col items-center justify-center gap-1 h-12 rounded-sm text-[11px] font-semibold';

  return (
    <div className="mobile-toolbar shrink-0 bg-surface-panel border-b border-surface-border lg:hidden">
      <div role="group" aria-label="Selection tools" className="grid grid-cols-6 gap-1 p-1">
        {tools.map(item => (
          <button key={item.tool} aria-label={item.label} aria-pressed={activeTool === item.tool}
            disabled={waveformOnly && item.tool !== 'time'}
            className={cn(style, 'disabled:opacity-40 aria-pressed:bg-brand-blue aria-pressed:text-white')}
            onClick={() => {
              useAppStore.getState().setActiveTab('edit');
              setActiveTool(!open && activeTool === item.tool ? null : item.tool);
              setOpen(false);
            }}>
            <item.Icon size={19} />
            {'short' in item ? item.short : item.label}
          </button>
        ))}
        <button className={cn(style, 'bg-white text-brand-blue aria-expanded:bg-brand-blue aria-expanded:text-white')}
          aria-expanded={open} aria-controls="tools-panel" onClick={() => setOpen(!open)}>
          <SlidersHorizontal size={19} />
          Tools
        </button>
      </div>
      <GestureHelp open={open} />
    </div>
  );
}

function MobileTimeline({tool,parameters}:{tool:'pitch'|'stretch';parameters:()=>void}) {
  const effect=useAppStore(s=>s.trackTools[tool]);
  const {draw,selected}=useTimeline();
  const busy=useAppStore(s=>s.isProcessing);
  const zoomed=useAppStore(s=>isSpectrogramViewZoomed(s.spectrogramView));
  const {resetSpectrogramView,setProcessorPanel,setEffect}=useAppStore.getState();
  const pitch=effect.kind==='pitch';
  const points=timeline(effect);
  const envelope=pitch || effect.mode==='curve';
  return <div className="time-mobile shrink-0 lg:hidden">
    <button disabled={busy} onClick={()=>setProcessorPanel(null)}>Done</button>
    {zoomed && <button onClick={resetSpectrogramView}>Fit</button>}
    {pitch && !zoomed && <strong>Pitch</strong>}
    {!pitch && <>
      <button disabled={busy} aria-pressed={!envelope} onClick={()=>setStretchMode(effect,'interval')}>Interval</button>
      <button disabled={busy} aria-pressed={envelope} onClick={()=>setStretchMode(effect,'curve')}>Curve</button>
    </>}
    {envelope && <button disabled={busy} aria-pressed={draw && (!pitch || effect.automate)} onClick={()=>{
      if(pitch && !effect.automate) setEffect({...effect,automate:true});
      else useTimeline.setState({draw:!draw});
    }}>{pitch && !effect.automate?'Automate':draw?'Freehand':'Points'}</button>}
    <button disabled={busy || !selected || selected>=points.length-1} aria-label={envelope?'Delete point':'Delete pin'} onClick={deletePoint}>
      <Trash2 size={16}/></button>
    <button className="parameters" onClick={parameters} aria-label="Tools">Tools</button>
  </div>;
}

function GestureHelp({ open, timeline = false }: { open: boolean; timeline?: boolean }) {
  const level = useAppStore(s => s.processorPanel && s.processorPanel in levelLimits &&
    (s.processorPanel !== 'gate' || s.gatePreview));
  const view = useAppStore(state => state.spectrogramView);
  const reset = useAppStore(state => state.resetSpectrogramView);
  const inverted = useAppStore(s => s.selectionInverted);
  const hasSelection = useAppStore(state => state.selections.length > 0);
  const sharedLoop = useAppStore(state => !!state.loopOverride?.length);
  const clear = useAppStore(state => state.clearSelections);
  const adding = useAppStore(state => state.addingSelection);
  const toggleAddSelection = useAppStore(state => state.toggleAddSelection);
  const active = useAppStore(state => state.activeTab === 'analysis' ? null : state.activeTool);
  const loaded = useAppStore(state => state.currentHistoryIndex >= 0);
  const instant = useAppStore(state => state.editMode === 'instant');
  const zoomed = isSpectrogramViewZoomed(view);
  const showActions = useAppStore(s => s.activeTab === 'edit' && !s.processorPanel && !s.findingSimilar) && hasSelection && !instant && !open;
  const hint = timeline ? 'Tap ruler to seek' : level ? 'Drag a dashed line' : !active ? 'Tap to seek' : instant ? 'Drag to apply gain' : adding ? 'Drag to add' : 'Drag to select';

  if (!loaded) return null;
  return (
    <div className="flex items-center justify-between gap-1 px-2 h-11 text-xs text-stone-600 bg-surface-main">
      <button className="h-11 min-w-11 px-1 text-brand-blue font-bold whitespace-nowrap disabled:text-stone-400"
        disabled={!zoomed} onClick={reset} aria-label="Reset zoom">
        {zoomed && !showActions ? (1 / getViewSpan(view)).toFixed(1) + '× · Fit' : 'Fit'}
      </button>
      {showActions ? <PickRegion compact /> : <span className={hasSelection ? "selection-hint text-center" : "text-center"}>
        {zoomed ? 'Pan with two fingers' : hasSelection ? hint : hint + ' · Pinch to zoom'}
      </span>}
      {hasSelection && !timeline && !instant && (
        <button aria-label="Add to selection" aria-pressed={adding} onClick={() => { useAppStore.getState().setActiveTab('edit'); toggleAddSelection(); }}
          className="h-11 px-1.5 flex items-center gap-1 font-bold text-brand-blue rounded-sm aria-pressed:bg-brand-blue aria-pressed:text-white">
          <SquarePlus size={15} />Add
        </button>
      )}
      {hasSelection && !timeline && <button aria-label="Invert selection" aria-pressed={inverted}
        className="h-11 px-1 text-brand-blue font-bold rounded-sm aria-pressed:bg-brand-blue aria-pressed:text-white"
        onClick={useAppStore.getState().invertSelection}>Invert</button>}
      <button aria-label="Clear selection" className="h-11 min-w-11 px-1 text-brand-blue font-bold disabled:text-stone-400"
        disabled={!hasSelection && !sharedLoop} onClick={clear}>Clear</button>
    </div>
  );
}
