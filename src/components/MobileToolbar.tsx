import { Brush, Lasso, MoveHorizontal, MoveVertical, SlidersHorizontal, SquareDashed } from 'lucide-react';
import { useAppStore } from '../store';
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
  const activeTool = useAppStore(state => state.activeTool);
  const setActiveTool = useAppStore(state => state.setActiveTool);
  const style = 'flex flex-col items-center justify-center gap-1 h-12 rounded-sm text-[11px] font-semibold';

  return (
    <div className="mobile-toolbar shrink-0 bg-surface-panel border-b border-surface-border lg:hidden">
      <div role="group" aria-label="Selection tools" className="grid grid-cols-6 gap-1 p-1">
        {tools.map(item => (
          <button key={item.tool} aria-label={item.label} aria-pressed={activeTool === item.tool}
            className={cn(style, 'aria-pressed:bg-brand-blue aria-pressed:text-white')}
            onClick={() => {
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
      <GestureHelp />
    </div>
  );
}

function GestureHelp() {
  const view = useAppStore(state => state.spectrogramView);
  const reset = useAppStore(state => state.resetSpectrogramView);
  const hasSelection = useAppStore(state => state.selections.length > 0);
  const clear = useAppStore(state => state.clearSelections);
  const active = useAppStore(state => state.activeTool);
  const loaded = useAppStore(state => state.currentHistoryIndex >= 0);
  const instant = useAppStore(state => state.editMode === 'instant');
  const zoomed = isSpectrogramViewZoomed(view);
  const hint = !active ? 'Tap to seek' : instant ? 'Drag to apply gain' : 'Drag to select';

  if (!loaded) return null;
  return (
    <div className="flex items-center justify-between gap-1 px-2 h-11 text-xs text-stone-600 bg-surface-main">
      <button className="h-11 min-w-11 px-1 text-brand-blue font-bold whitespace-nowrap disabled:text-stone-400"
        disabled={!zoomed} onClick={reset} aria-label="Reset zoom">
        {zoomed ? (1 / getViewSpan(view)).toFixed(1) + '× · Fit' : 'Fit'}
      </button>
      <span className="text-center">
        {zoomed ? 'Pan with two fingers' : hint + ' · Pinch to zoom'}
      </span>
      <button aria-label="Clear selection" className="h-11 min-w-11 px-1 text-brand-blue font-bold disabled:text-stone-400"
        disabled={!hasSelection} onClick={clear}>Clear</button>
    </div>
  );
}
