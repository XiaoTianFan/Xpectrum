import { ChevronsUpDown } from 'lucide-react';
import { useAppStore, type AppState } from '../../store';
import {
  guideDb,
  grabbedRow,
  guideRows,
  levelGuide,
  levelLimits,
  withLevel,
  type LevelEffect,
} from '../../lib/analysis/levelOverlay';

function activeLevel(s: AppState) {
  const tool = s.processorPanel;
  if (!tool || !(tool in levelLimits) || (tool === 'gate' && !s.gatePreview)) return null;
  const effect = s.trackTools[tool as LevelEffect['kind']];
  return levelGuide(effect) ? effect : null;
}

export type LevelDrag = {
  kind: 'level';
  original: LevelEffect;
  current: LevelEffect;
  startY: number;
  paneHeight: number;
  row: number;
  range: number;
  dragged: boolean;
};

// Capture on the editor so the gesture survives a merge/split of the two
// lines. Measure from the grabbed row, even if a finger lands off-center.
export function beginLevelDrag(target: EventTarget, clientY: number, range: number): LevelDrag | null {
  const pane = target instanceof Element && target.closest('.level-guides > div');
  const original = activeLevel(useAppStore.getState());
  if (!pane || !original) return null;
  const { top, height } = pane.getBoundingClientRect();
  const rows = guideRows(levelGuide(original).db, range, height);
  const row = grabbedRow(rows, (clientY - top) / height);
  return {
    kind: 'level',
    original,
    current: original,
    startY: clientY,
    paneHeight: height,
    row,
    range,
    dragged: false,
  };
}

let tap: { effect: LevelEffect; time: number; x: number; y: number } | undefined;

export function moveLevelDrag(drag: LevelDrag, clientY: number, touch: boolean) {
  const s = useAppStore.getState();
  if (activeLevel(s) !== drag.current || s.isProcessing) return;
  const dy = clientY - drag.startY;
  if (!drag.dragged && Math.abs(dy) < (touch ? 3 : 1)) return;
  drag.dragged = true;
  tap = undefined;
  const y = drag.row + dy / drag.paneHeight;
  const db = dy === 0 ? levelGuide(drag.original).db : guideDb(y, drag.range, drag.current.kind);
  if (db === levelGuide(drag.current).db) return;
  drag.current = withLevel(drag.current, db);
  s.setEffect(drag.current);
}

export function finishLevelDrag(drag: LevelDrag, x: number, y: number) {
  if (drag.dragged || activeLevel(useAppStore.getState()) !== drag.current) return;
  const time = performance.now();
  if (tap?.effect === drag.current && time - tap.time < 400 && Math.hypot(x - tap.x, y - tap.y) <= 16) {
    const defaults = useAppStore.getInitialState().trackTools[drag.current.kind];
    useAppStore.getState().setEffect(withLevel(drag.current, levelGuide(defaults).db));
    tap = undefined;
  } else tap = { effect: drag.current, time, x, y };
}

export function cancelLevelDrag(drag: LevelDrag) {
  tap = undefined;
  const s = useAppStore.getState();
  if (drag.dragged && activeLevel(s) === drag.current && !s.isProcessing) s.setEffect(drag.original);
}

// Read the controls directly so the guide follows a slider even while the
// previous preview is playing or no samples cross the new threshold.
export function LevelGuides({ channels, height, range }: { channels: number; height: number; range: number }) {
  const effect = useAppStore(activeLevel);
  const guide = levelGuide(effect);
  if (!guide || !height) return null;
  const rows = guideRows(guide.db, range, height / channels);
  const value = guide.db + ' ' + guide.unit;
  const label = guide.name + ' ' + value;
  return (
    <div
      className="plot-layer level-guides"
      role="img"
      aria-label={label}
      title="Drag to adjust. Double-click or double-tap to reset."
    >
      {Array.from({ length: channels }, (_, c) => (
        <div key={c} style={{ top: (100 * c) / channels + '%', height: 100 / channels + '%' }}>
          {rows.map((y, i) => (
            <i key={i} style={{ top: 100 * y + '%' }} />
          ))}
          {c === 0 && (
            <span style={{ top: 'clamp(10px, ' + 100 * rows.at(-1) + '%, 100% - 10px)' }}>
              <ChevronsUpDown size={13} aria-hidden />
              {effect.kind === 'deess' ? 'Band RMS ' : ''}
              {value}
            </span>
          )}
        </div>
      ))}
    </div>
  );
}
