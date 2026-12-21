import { create } from 'zustand';
import { useAppStore, type AudioHistoryState, type AppState } from '../store';
import { refreshRegions } from './audioEngine';
import { extent, place, region, type DropMode, type PickMode, type Placement, type Region } from './dsp/region';
import { renderRegion } from './dsp/regionRender';
import { joinWarps } from './processors/warp';

const current = (s: AppState) => s.audioHistory[s.currentHistoryIndex];
// Position changes stay local to the floating selection. All steps share
// one clip. Paste / Replace then creates a single permanent document edit.
const empty = { draft: null as Placement | null, before: 0, after: 0, past: [] as Placement[], future: [] as Placement[] };
export const usePlacement = create(() => empty);
export const cancelPlacement = () => usePlacement.setState(empty);
let clipboard: Region | null = null;

function eligible(s: AppState) {
  return current(s) && s.activeTab === 'edit' && !s.processorPanel && !s.findingSimilar && !s.isProcessing && s.editMode === 'manual';
}

// Keep transient UI out of undo history. Never cut a stale selection after
// a tab switch, document change or undo. A copy can be pasted repeatedly.
useAppStore.subscribe((s, prev) => {
  if (
    s.activeRecording !== prev.activeRecording ||
    s.recordings !== prev.recordings ||
    current(s)?.sampleRate !== current(prev)?.sampleRate ||
    current(s)?.channels !== current(prev)?.channels
  )
    clipboard = null;
  const p = usePlacement.getState().draft;
  if (!p) return;
  if (
    !eligible(s) ||
    current(s) !== current(prev) ||
    s.selections !== prev.selections ||
    s.selectionInverted !== prev.selectionInverted ||
    (s.activeTool !== prev.activeTool && s.blend === prev.blend) ||
    s.addingSelection !== prev.addingSelection
  )
    cancelPlacement();
  else if ((s.blend === 100) !== (prev.blend === 100)) {
    const clip = region(current(s).audioBuffer, s.selections, s.selectionInverted, s.blend === 100);
    if (clip) showPosition({ ...p, clip, bins: 0 }, [], []);
    else cancelPlacement();
  }
});

export function beginPlacement(mode: PickMode) {
  const s = useAppStore.getState();
  if (!eligible(s) || !s.selections.length) return false;
  const draft = usePlacement.getState().draft;
  if (draft) {
    position({ ...draft, mode });
    return true;
  }
  const clip = region(current(s).audioBuffer, s.selections, s.selectionInverted, s.blend === 100);
  if (!clip) {
    s.setProcessingWarning('The inverted selection is empty.');
    return false;
  }
  s.setProcessingWarning(null);
  usePlacement.setState({ ...empty, draft: { clip, mode, offset: 0, bins: 0 } });
  return true;
}

export function position(p: Placement, origin = usePlacement.getState().draft) {
  const {past, future} = usePlacement.getState();
  const changed = origin && (p.offset !== origin.offset || p.bins !== origin.bins || p.mode !== origin.mode);
  showPosition(p, changed ? [...past.slice(-255), origin] : past, changed ? [] : future);
}

export function travelPlacement(direction: -1 | 1) {
  const {draft, past, future} = usePlacement.getState();
  if (!draft) return false;
  if (useAppStore.getState().isProcessing) return true;
  if (direction === -1) {
    if (past.length) showPosition(past.at(-1), past.slice(0,-1), [...future, draft]);
    else cancelPlacement();
  } else if (future.length) showPosition(future.at(-1), [...past, draft], future.slice(0,-1));
  return true;
}

function showPosition(p: Placement, past: Placement[], future: Placement[]) {
  const { before, after, start, end } = extent(p);
  const s = useAppStore.getState();
  const { startX, endX } = s.spectrogramView;
  const length = p.clip.audio.length;
  // Fit extensions on release, keeping the pixel scale stable under the finger.
  if ((before || after || start >= endX * length || end <= startX * length) && (startX || endX !== 1))
    s.resetSpectrogramView();
  usePlacement.setState({ draft: p, before, after, past, future });
}

export function jump(where: 'before' | 'after' | 'cursor') {
  const p = usePlacement.getState().draft;
  if (!p) return;
  const { start, end, audio } = p.clip;
  const cursor = Math.round((useAppStore.getState().playheadProgress / 100) * audio.length);
  position(place(p, where === 'before' ? -end : (where === 'after' ? audio.length : cursor) - start, p.bins));
}

export async function commitPlacement(drop: DropMode, repeat = false) {
  const s = useAppStore.getState();
  if (!eligible(s)) return false;
  const source = current(s);
  const target = source.audioBuffer;
  let p = usePlacement.getState().draft;
  if (!p && repeat && clipboard) {
    p = {
      clip: clipboard,
      mode: 'copy',
      offset: Math.round((target.length * s.playheadProgress) / 100) - clipboard.start,
      bins: 0,
    };
  }
  if (!p || (!p.offset && !p.bins && p.clip.audio === target)) return false;
  s.setIsProcessing(true);
  s.setProcessingWarning(null);
  try {
    const { audio, options } = await placementRevision(source, p, drop);
    if (current(useAppStore.getState()) !== source) return false;
    s.pushAudioHistory(audio, options);
    clipboard = p.clip;
    return true;
  } catch (error) {
    console.error('Selection placement failed', error);
    s.setProcessingWarning('Could not place this selection. Try a shorter range or a smaller extension.');
    return false;
  } finally {
    s.setIsProcessing(false);
  }
}

export function placementKey(e: KeyboardEvent) {
  const s = useAppStore.getState();
  if (!eligible(s) || e.defaultPrevented || e.altKey) return false;
  const p = usePlacement.getState().draft;
  const key = e.key.toLowerCase();
  if (e.ctrlKey || e.metaKey) {
    if ((key === 'c' || key === 'x') && s.selections.length && !e.shiftKey) {
      if (!e.repeat && beginPlacement(key === 'c' ? 'copy' : 'move') && e.target instanceof HTMLInputElement)
        e.target.blur();
    } else if (key === 'v' && (p || clipboard)) {
      if (!e.repeat) {
        if (p && !p.bins && !p.offset) jump('cursor');
        void commitPlacement(e.shiftKey ? 'replace' : 'paste', true);
      }
    } else return false;
  } else if (p) {
    const step = e.shiftKey ? 10 : 1;
    const { clip, offset, bins } = p;
    const increment = Math.max(1, Math.round(clip.audio.sampleRate * 0.001));
    switch (key) {
      case 'escape':
        cancelPlacement();
        break;
      case 'enter':
        if (!e.repeat) void commitPlacement(e.shiftKey ? 'replace' : 'paste');
        break;
      case 'home':
        jump('before');
        break;
      case 'end':
        jump('after');
        break;
      case 'arrowleft':
      case 'arrowright':
        position(place(p, offset + (key === 'arrowleft' ? -1 : 1) * step * increment, bins));
        break;
      case 'arrowup':
      case 'arrowdown':
        position(place(p, offset, bins + (key === 'arrowdown' ? -1 : 1) * step));
        break;
      default:
        return false;
    }
  } else return false;
  e.preventDefault();
  return true;
}

export async function placementRevision(
  source: AudioHistoryState, p: Placement, drop: DropMode, job?: import('./dsp/pool').JobProgress,
) {
  const target = source.audioBuffer;
  const { clip, mode, offset } = p;
  const { before, after, start } = extent(p, target);
  const audio = await renderRegion(p, drop, undefined, target);
  const ranges = clip.spans.map((span) => ({ start: span.start + offset, end: span.end + offset }));
  if (mode === 'move') ranges.push(...clip.spans);
  const result = await refreshRegions(source, audio, ranges, job);
  const shift = before / source.sampleRate;
  const timeMap =
    before || after
      ? joinWarps(source.timeMap, [
          { x: 0, y: shift },
          { x: source.duration, y: source.duration + shift },
        ])
      : source.timeMap;
  return {
    audio: {
      ...source,
      ...result,
      timeMap,
      operation: { id: crypto.randomUUID(), type: mode, createdAt: Date.now(), selectionCount: clip.shapes.length },
    },
    options: { placedAt: start + before },
  };
}
