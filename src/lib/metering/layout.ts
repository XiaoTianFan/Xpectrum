import { MeterId, meterIds, meters, optionalMeters } from './catalog';

export type Size = { w: number; h: number };
export type Mode = 'wide' | 'medium' | 'narrow';
type Sizes = Partial<Record<MeterId, Size>>;
// A stack occupies one regular column. Keep independent card sizes for
// later detaching, plus a shared width and per-member heights for the stack.
type Stack = { w: number; items: { id: MeterId; h: number }[] };
export type Layout = {
  order: MeterId[];
  hidden: MeterId[];
  sizes: Record<Mode, Sizes>;
  stacks: Record<Mode, Stack[]>;
};
export const layoutKey = 'xpectrum.meter-layout.v1';

export function defaultLayout(): Layout {
  return { order: [...meterIds], hidden: [...optionalMeters], sizes: { wide: {}, medium: {}, narrow: {} },
    stacks: { wide: [], medium: [], narrow: [] } };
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

type Grid = ReturnType<typeof geometry>;
export type MeterBox = Size & { x: number; y: number; rowHeight: number; stack: MeterId[] };
export type Plan = Map<MeterId, MeterBox>;
export type Drop = 'move' | 'above' | 'below';

function stackOf(layout: Layout, mode: Mode, id: MeterId) {
  return layout.stacks[mode].find(s => s.items.some(item => item.id === id));
}

const minimum = (grid: Grid) => 126 / grid.step;
const total = (stack: Stack) => stack.items.reduce((sum, item) => sum + item.h, 0);

// Fill the height of a hidden member, and enforce a readable minimum
// even after rotating the device. Never mutate stored proportions.
function members(stack: Stack, hidden: MeterId[], grid: Grid) {
  const visible = stack.items.filter(item => !hidden.includes(item.id));
  const min = minimum(grid);
  const height = Math.max(total(stack), min * visible.length);
  // Distribute the total proportionally. Pin any panes below the
  // minimum first, then split the remainder among the unconstrained ones.
  let room = height;
  let weight = visible.reduce((sum, item) => sum + item.h, 0);
  for (const { h } of [...visible].sort((a, b) => a.h - b.h)) {
    if (room * h >= min * weight) break;
    room -= min;
    weight -= h;
  }
  return visible.map(({ id, h }) => ({ id, h: weight > 0 ? Math.max(min, room * h / weight) : min }));
}

// Place whole columns with the same fill, shrink and wrap rules as
// standalone meters. A flat list keeps each active canvas mounted while
// previewing and committing a drop, even when its column changes.
export function planMeters(layout: Layout, grid: Grid): Plan {
  const plan: Plan = new Map();
  const columns = new Map<MeterId, { id: MeterId; h: number }[]>();
  const sizes = new Map<MeterId, Size>();
  const automatic = (id: MeterId) => !layout.sizes[grid.mode][id] && !columns.has(id);
  for (const id of layout.order) {
    if (layout.hidden.includes(id)) continue;
    const stack = stackOf(layout, grid.mode, id);
    if (!stack) sizes.set(id, meterSize(layout, id, grid));
    else {
      const items = members(stack, layout.hidden, grid);
      const first = items[0].id;
      if (columns.has(first)) continue;
      columns.set(first, items);
      sizes.set(first, { w: bounded(stack.w, grid.minWidth, grid.columns),
        h: items.reduce((sum, item) => sum + item.h, 0) });
    }
  }
  const enabled = [...sizes.keys()];
  let y = 0;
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
    let x = 0;
    const rowHeight = Math.max(0, ...row.map(id => sizes.get(id).h));
    for (const id of row) {
      const { w, h } = sizes.get(id);
      const items = columns.get(id) ?? [{ id, h }];
      const stack = items.map(item => item.id);
      let top = y;
      for (const item of items) {
        plan.set(item.id, { x, y: top, w, h: item.h, rowHeight, stack });
        top += item.h;
      }
      x += w;
    }
    y += rowHeight;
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
  return plan;
}

export function arrange(layout: Layout, grid: Grid): Map<MeterId, Size> {
  return new Map([...planMeters(layout, grid)].map(([id, { w, h }]) => [id, { w, h }]));
}

function withStacks(layout: Layout, mode: Mode, stacks: Stack[]) {
  return { ...layout, stacks: { ...layout.stacks, [mode]: stacks } };
}

function withSize(layout: Layout, mode: Mode, id: MeterId, size: Size) {
  return { ...layout, sizes: { ...layout.sizes, [mode]: { ...layout.sizes[mode], [id]: size } } };
}

// The title and side edges keep the original move gesture. Only the
// middle of the plot is a stack target, leaving a way out on small screens.
export function dropZone(x: number, y: number): Drop {
  if (x < .18 || x > .82 || y < 0 || y > 1) return 'move';
  return y < .5 ? 'above' : 'below';
}

export function placeMeter(layout: Layout, grid: Grid, plan: Plan, id: MeterId, target: MeterId, drop: Drop): Layout {
  if (id === target || !plan.has(id) || !plan.has(target)) return layout;
  const { mode } = grid;
  const from = stackOf(layout, mode, id);
  const to = stackOf(layout, mode, target);
  if (!from && !to && drop === 'move') return { ...layout, order: reorder(layout.order, id, target) };
  const dest = plan.get(target);
  let result = layout;
  let stacks = layout.stacks[mode].slice();
  const same = from && from === to;
  // Keep the target column's footprint. When one card leaves a stack,
  // distribute its space among its former neighbors.
  if (from && !(same && drop !== 'move')) {
    stacks = stacks.filter(s => s !== from);
    const items = from.items.filter(item => item.id !== id);
    if (items.length === 1) result = withSize(result, mode, items[0].id, { w: from.w, h: total(from) });
    else {
      const extra = (total(from) - items.reduce((sum, item) => sum + item.h, 0)) / items.length;
      stacks.push({ w: from.w, items: items.map(({ id, h }) => ({ id, h: h + extra })) });
    }
  }
  const order = layout.order.filter(m => m !== id);
  const movingForward = [...plan.keys()].indexOf(id) < [...plan.keys()].indexOf(target);
  let anchor = target;
  if (drop === 'move') {
    const group = stacks.find(s => s.items.some(item => item.id === target));
    const groupOrder = group && order.filter(m => group.items.some(item => item.id === m));
    if (groupOrder) anchor = movingForward ? groupOrder.at(-1) : groupOrder[0];
  } else {
    stacks = stacks.filter(s => s !== to);
    const items = (to?.items ?? [{ id: target, h: dest.rowHeight }]).filter(item => item.id !== id);
    const insert = items.findIndex(m => m.id === target) + Number(drop === 'below');
    if (same) items.splice(insert, 0, from.items.find(m => m.id === id));
    else {
      const count = items.length + 1;
      const height = Math.max(to ? total(to) : dest.rowHeight, count * minimum(grid));
      const share = height / count;
      const sum = items.reduce((sum, item) => sum + item.h, 0);
      for (let i = 0; i < items.length; i++) items[i] = { id: items[i].id, h: items[i].h / sum * (height - share) };
      items.splice(insert, 0, { id, h: share });
    }
    stacks.push({ w: dest.w, items });
  }
  const after = drop === 'move' ? movingForward : drop === 'below';
  order.splice(order.indexOf(anchor) + Number(after), 0, id);
  return { ...withStacks(result, mode, stacks), order };
}

// A resize on an internal boundary transfers height to/from the next
// member. The bottom handle changes the total height. All share one width.
export function sizeMeter(layout: Layout, grid: Grid, plan: Plan, id: MeterId, requested: Size) {
  const stack = stackOf(layout, grid.mode, id);
  if (!stack) return withSize(layout, grid.mode, id, resize(requested, grid.columns, grid.minWidth));
  const visible = members(stack, layout.hidden, grid);
  const index = visible.findIndex(item => item.id === id);
  const current = visible[index];
  const below = visible[index + 1];
  const min = minimum(grid);
  const max = below ? current.h + below.h - min : 80;
  const h = bounded(requested.h, min, Math.max(current.h, max));
  const w = bounded(requested.w, grid.minWidth, grid.columns);
  const delta = h - plan.get(id).h;
  if (below) below.h -= delta;
  current.h = h;
  const full = visible.reduce((sum, item) => sum + item.h, 0);
  // Reserve the old proportion of hidden members for when they return.
  const originalHeight = total(stack);
  const reserved = stack.items.filter(item => layout.hidden.includes(item.id))
    .reduce((sum, item) => sum + item.h / originalHeight, 0);
  const items = stack.items.map(item => {
    const part = visible.find(v => v.id === item.id);
    return { id: item.id, h: part ? part.h * (1 - reserved) : full * item.h / originalHeight };
  });
  return withStacks(layout, grid.mode, layout.stacks[grid.mode].map(s => s === stack ? { w, items } : s));
}

// Target values and edges are frozen at pointer down. Reflow must not move
// a snap point away from the pointer while the user is trying to reach it.
export type SnapTarget = Size & { id: MeterId; natural: Size; right: number; bottom: number };
export function snapSize(raw: Size, targets: SnapTarget[], grid: ReturnType<typeof geometry>, tolerance = 6, stacked = false) {
  const { columns, minWidth, unit, step } = grid;
  const size = resize(raw, columns, minWidth);
  const min = stacked ? minimum(grid) : 21;
  if (stacked) size.h = bounded(raw.h, min, 80);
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
      if (h >= min && h <= 80 && d < dy) {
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
      const used = new Set<MeterId>();
      const groups = data.stacks?.[mode];
      if (Array.isArray(groups)) for (const group of groups) {
        if (!Array.isArray(group?.items) || !Number.isFinite(group.w) || group.w <= 0) continue;
        const items: Stack['items'] = [];
        for (const part of group.items) {
          if (!meterIds.includes(part?.id) || used.has(part.id) || items.some(m => m.id === part.id) ||
            !Number.isFinite(part.h) || part.h <= 0) continue;
          items.push({ id: part.id, h: bounded(part.h, 1, 80) });
        }
        if (items.length > 1) {
          prefs.stacks[mode].push({ w: bounded(group.w, 0, mode === 'wide' ? 12 : mode === 'medium' ? 6 : 1), items });
          items.forEach(item => used.add(item.id));
        }
      }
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
