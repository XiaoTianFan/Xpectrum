import { MeterId, meterIds, meters, optionalMeters } from './catalog';

export type Size = { w: number; h: number };
export type Mode = 'wide' | 'medium' | 'narrow';
type Sizes = Partial<Record<MeterId, Size>>;
export type Layout = { order: MeterId[]; hidden: MeterId[]; sizes: Record<Mode, Sizes> };
export const layoutKey = 'xpectrum.meter-layout.v1';

export function defaultLayout(): Layout {
  return { order: [...meterIds], hidden: [...optionalMeters], sizes: { wide: {}, medium: {}, narrow: {} } };
}

const bounded = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));

export function geometry(width: number, height: number, contentWidth = width) {
  const mode: Mode = width >= 1060 ? 'wide' : width >= 580 ? 'medium' : 'narrow';
  const columns = mode === 'wide' ? 12 : mode === 'medium' ? 6 : 1;
  const step = mode === 'wide' ? Math.max(6.25, Math.min(14, (height - 13) / 82))
    : Math.max(6.6, Math.min(8, (height - 6) / 24));
  // Keep the original units for stored layouts, but allow fractional spans.
  const unit = Math.max(1, contentWidth) / columns;
  return { mode, columns, step, height, unit, minWidth: Math.min(columns, (mode === 'narrow' ? 174 : 198) / unit) };
}

export function resize(size: Size, columns: number, minWidth = 0): Size {
  return { w: bounded(size.w, minWidth, columns), h: bounded(size.h, 21, 80) };
}

export function meterSize(layout: Layout, id: MeterId, grid: ReturnType<typeof geometry>): Size {
  const base = meters[id].columns;
  const w = grid.mode === 'medium' && base === 4 ? 6 : Math.min(base, grid.columns);
  const h = meterIds.indexOf(id) < 4 ? 24 : 29;
  return resize(layout.sizes[grid.mode][id] ?? { w, h }, grid.columns, grid.minWidth);
}

// Fill gaps using only tiles the user hasn't sized. Keep the visible order
// identical to the keyboard order, including after a drag or a hidden meter.
export function arrange(layout: Layout, grid: ReturnType<typeof geometry>) {
  const enabled = layout.order.filter(id => !layout.hidden.includes(id));
  const sizes = new Map(enabled.map(id => [id, meterSize(layout, id, grid)]));
  const automatic = (id: MeterId) => !layout.sizes[grid.mode][id];
  let row: MeterId[] = [];
  let remaining = grid.columns;
  const finish = () => {
    const flexible = row.filter(automatic);
    for (const tile of flexible) sizes.get(tile).w += Math.max(0, remaining) / flexible.length;
    const tallest = Math.max(0, ...row.map(tile => sizes.get(tile).h));
    for (const tile of flexible) sizes.get(tile).h = tallest;
    if (enabled.length === 1 && flexible.length) {
      const size = sizes.get(flexible[0]);
      size.h = bounded((grid.height - 14) / grid.step, size.h, 80);
    }
    row = [];
    remaining = grid.columns;
  };
  for (const id of enabled) {
    const size = sizes.get(id);
    if (size.w > remaining + 1e-8) {
      // Absorb small adjustments in automatic neighbors before wrapping.
      // Never shrink a user's explicit size, even during the drag preview.
      const eligible = [...row, id].filter(automatic);
      const charts = eligible.filter(tile => grid.mode === 'wide' && sizes.get(tile).w > 3);
      const excess = size.w - remaining;
      const flexible = charts.length >= excess ? charts : eligible;
      const room = flexible.map(tile => {
        const width = sizes.get(tile).w;
        // A phone starts with full-width cards. When a resized card
        // leaves room, allow the next automatic card to fill the gap.
        const allowance = grid.mode === 'narrow' ? (tile === id ? 1 : 0)
          : grid.mode === 'wide' && width > 3 ? 1 : .25;
        return Math.min(allowance, width - grid.minWidth);
      });
      const available = room.reduce((sum, n) => sum + n, 0);
      if (excess <= available + 1e-8) {
        flexible.forEach((tile, index) => {
          const delta = excess * room[index] / available;
          sizes.get(tile).w -= delta;
          if (tile !== id) remaining += delta;
        });
      } else finish();
    }
    row.push(id);
    remaining -= size.w;
    if (remaining < 1e-8) finish();
  }
  finish();
  return sizes;
}

// Target values and edges are frozen at pointer down. Reflow must not move
// a snap point away from the pointer while the user is trying to reach it.
export type SnapTarget = Size & { id: MeterId; natural: Size; right: number; bottom: number };
export function snapSize(raw: Size, targets: SnapTarget[], grid: ReturnType<typeof geometry>, tolerance = 6) {
  const { columns, minWidth, unit, step } = grid;
  const size = resize(raw, columns, minWidth);
  let width: MeterId | undefined, height: MeterId | undefined;
  let dx = tolerance, dy = tolerance;
  for (const target of targets) {
    for (const w of [target.w, target.natural.w, target.right]) {
      const d = Math.abs(w - raw.w) * unit;
      if (w >= minWidth && w <= columns && d < dx) {
        dx = d;
        width = target.id;
        size.w = w;
      }
    }
    for (const h of [target.h, target.natural.h, target.bottom]) {
      const d = Math.abs(h - raw.h) * step;
      if (h >= 21 && h <= 80 && d < dy) {
        dy = d;
        height = target.id;
        size.h = h;
      }
    }
  }
  return { size, width, height };
}

export function reorder(order: MeterId[], from: MeterId, to: MeterId) {
  const result = order.slice();
  const target = order.indexOf(to);
  if (target < 0 || !result.includes(from)) return result;
  result.splice(order.indexOf(from), 1);
  result.splice(target, 0, from);
  return result;
}

export function readLayout(): Layout {
  const prefs = defaultLayout();
  try {
    const data = JSON.parse(localStorage.getItem(layoutKey) || '{}');
    if (Array.isArray(data.hidden)) prefs.hidden = meterIds.filter(id => data.hidden.includes(id));
    if (Array.isArray(data.order)) {
      prefs.order = Array.from(new Set<MeterId>([...data.order, ...meterIds])).filter(id => meterIds.includes(id));
      // Migrate existing dashboards without changing the user's relative order.
      if (!data.order.includes('pitch')) {
        prefs.order.splice(prefs.order.indexOf('pitch'), 1);
        prefs.order.splice(prefs.order.indexOf('spectrum') + 1, 0, 'pitch');
        if (prefs.hidden.length === meterIds.length - 1 && !prefs.hidden.includes('pitch')) prefs.hidden.push('pitch');
      }
    }
    for (const mode of ['wide', 'medium', 'narrow'] as const) {
      for (const id of meterIds) {
        const size = data.sizes?.[mode]?.[id];
        if (Number.isFinite(size?.w) && Number.isFinite(size?.h)) {
          prefs.sizes[mode][id] = resize(size, mode === 'wide' ? 12 : mode === 'medium' ? 6 : 1);
        }
      }
    }
  } catch {
    // Storage can be blocked in a private tab. The in-memory layout still works.
  }
  return prefs;
}
