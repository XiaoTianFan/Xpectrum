import type { SelectionArea, SpectrogramTimeView } from '../store';
import { getViewSpan, selectionToDisplaySelections, worldXToDisplayX, type NormalizedPoint } from './spectrogramView';

export type ResizeHit = {
  selection: SelectionArea;
  x?: 'startX' | 'endX';
  y?: 'startY' | 'endY';
  cursor: string;
};

// Work in CSS pixels for a consistent finger target at any zoom. Test the
// original edges, never the viewport boundary of a clipped rectangle.
export function hitSelection(
  selections: SelectionArea[],
  channels: number,
  view: SpectrogramTimeView,
  point: NormalizedPoint,
  width: number,
  height: number,
  touch: boolean,
) {
  const r = touch ? 15 : 6;
  let best: ResizeHit = null,
    distance = Infinity;
  for (let i = selections.length - 1; i >= 0; i--) {
    const selection = selections[i];
    if (!['time', 'frequency', 'rectangle'].includes(selection.type)) continue;
    const time = selection.type === 'time',
      band = selection.type === 'frequency';
    for (const shape of time ? [selection] : selectionToDisplaySelections(selection, channels)) {
      const x0 = band ? 0 : worldXToDisplayX(shape.startX, view),
        x1 = band ? 1 : worldXToDisplayX(shape.endX, view);
      const y0 = time ? 0 : shape.startY,
        y1 = time ? 1 : shape.endY;
      const { x, y } = point;
      if (
        x < Math.min(x0, x1) - r / width ||
        x > Math.max(x0, x1) + r / width ||
        y < Math.min(y0, y1) - r / height ||
        y > Math.max(y0, y1) + r / height
      )
        continue;
      const sx = Math.abs(x - x0) < Math.abs(x - x1),
        sy = Math.abs(y - y0) < Math.abs(y - y1);
      const ex = sx ? x0 : x1,
        ey = sy ? y0 : y1;
      const dx = band || ex < 0 || ex > 1 ? Infinity : Math.abs(x - ex) * width;
      const dy = time ? Infinity : Math.abs(y - ey) * height;
      const d = Math.min(dx, dy);
      if (d > r || d >= distance) continue;
      distance = d;
      const same = (ex === Math.min(x0, x1)) === (ey === Math.min(y0, y1));
      best = {
        selection,
        x: dx <= r ? (sx ? 'startX' : 'endX') : undefined,
        y: dy <= r ? (sy ? 'startY' : 'endY') : undefined,
        cursor: dx > r ? 'ns-resize' : dy > r ? 'ew-resize' : same ? 'nwse-resize' : 'nesw-resize',
      };
    }
  }
  return best;
}

export function resizeSelection(hit: ResizeHit, view: SpectrogramTimeView, dx: number, dy: number, channels: number) {
  const next = { ...hit.selection };
  const clamp = (v: number) => Math.max(0, Math.min(1, v));
  if (hit.x) next[hit.x] = clamp(next[hit.x] + dx * getViewSpan(view));
  if (hit.y) next[hit.y] = clamp(next[hit.y] + dy * (next.coordinateSpace === 'channel-local' ? channels : 1));
  return next;
}
