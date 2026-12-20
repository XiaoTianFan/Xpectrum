import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dropZone, placeMeter, planMeters, sizeMeter, arrange, defaultLayout, geometry, meterSize, readLayout, reorder, resize, snapSize } from './layout';
import { meterIds } from './catalog';

test('automatic widths fill open space without changing stored sizes or order', () => {
  const l = defaultLayout();
  const desktop = geometry(1280, 530);
  const widths = () => [...arrange(l, desktop).values()].map(size => size.w);
  assert.deepEqual(widths(), [3, 3, 3, 3, 6, 3, 3, 3, 3, 3, 3]);
  l.hidden.push('pitch');
  assert.deepEqual(widths(), [3, 3, 3, 3, 6, 3, 3, 4, 4, 4]);
  l.sizes.wide.levels = { w: 4, h: 32 };
  assert.deepEqual(widths(), [4, 4, 4, 3, 6, 3, 3, 3, 3, 3]);
  l.hidden.pop();
  assert.deepEqual(widths(), [4, 4, 4, 3, 6, 3, 3, 3, 3, 3, 12]);
  assert.deepEqual(arrange(l, desktop).get('levels'), l.sizes.wide.levels);
  l.hidden = meterIds.filter(id => id !== 'spread');
  assert.deepEqual(widths(), [12]);
  assert.equal(arrange(l, geometry(390, 660)).get('spread').w, 1);
  l.hidden = [...meterIds];
  assert.equal(arrange(l, desktop).size, 0);
});

test('saved arrangements survive breakpoints without overflowing narrow screens', () => {
  const layout = defaultLayout();
  layout.sizes.wide.spectrum = { w: 9, h: 36 };
  layout.sizes.narrow.spectrum = { w: 1, h: 45 };
  assert.deepEqual(meterSize(layout, 'spectrum', geometry(1280, 720)), { w: 9, h: 36 });
  assert.deepEqual(meterSize(layout, 'spectrum', geometry(375, 680)), { w: 1, h: 45 });
  assert.deepEqual(resize({ w: 9, h: 10 }, 6), { w: 6, h: 21 });
  const order = reorder(meterIds, 'levels', 'vu');
  assert.deepEqual(order.slice(0, 3), ['vu', 'levels', 'loudness']);
  assert.deepEqual(reorder(order, 'levels', 'vu'), meterIds);
});

test('storage can be missing, blocked, corrupt or from a different meter catalog', t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new Error('denied'); } });
  assert.deepEqual(readLayout(), defaultLayout());
  let value = '{';
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => value } });
  assert.deepEqual(readLayout(), defaultLayout());
  value = JSON.stringify({ order: ['vu', 'vu', 'unknown'], hidden: ['image', 'unknown'],
    sizes: { wide: { levels: { w: 68, h: -12 } } } });
  const layout = readLayout();
  assert.equal(layout.order[0], 'vu');
  assert.equal(layout.order.length, meterIds.length);
  assert.deepEqual(layout.hidden, ['image']);
  assert.deepEqual(layout.sizes.wide.levels, { w: 12, h: 21 });
  const old = meterIds.filter(id => id !== 'pitch').reverse();
  value = JSON.stringify({ order: old, hidden: ['vu'] });
  const migrated = readLayout();
  assert.deepEqual(migrated.order.filter(id => id !== 'pitch'), old);
  assert.equal(migrated.order.indexOf('pitch'), migrated.order.indexOf('spectrum') + 1);
  assert.deepEqual(migrated.hidden, ['vu']);
  value = JSON.stringify({ order: old, hidden: old });
  assert.equal(readLayout().hidden.length, meterIds.length);
});

test('fractional meter sizes survive storage and allow automatic neighbors to flex and wrap', t => {
  const layout = defaultLayout();
  const grid = geometry(1240, 750, 1200);
  layout.sizes.wide.levels = { w: 3.17, h: 25.325 };
  const sized = arrange(layout, grid);
  assert.deepEqual(sized.get('levels'), layout.sizes.wide.levels);
  assert.equal(sized.get('vu').h, 25.325);
  assert.ok(Math.abs(3.17 + 3 * sized.get('vu').w - 12) < 1e-8);
  layout.sizes.wide.levels.w = 4.175;
  const wrapped = arrange(layout, grid);
  assert.ok(Math.abs(wrapped.get('vu').w * 2 + 4.175 - 12) < 1e-8);
  assert.equal(wrapped.get('correlation').h, 29);
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });
  layout.sizes.narrow.vu = { w: .558, h: 27.125 };
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => JSON.stringify(layout) } });
  assert.deepEqual(readLayout(), layout);
});

test('phone widths can fit two cards and wrap again without losing the saved size', () => {
  const layout = defaultLayout();
  layout.sizes.narrow.levels = { w: .49, h: 23.125 };
  const pair = arrange(layout, geometry(390, 844, 382));
  assert.equal(pair.get('levels').w, .49);
  assert.equal(pair.get('vu').w, .51);
  assert.equal(pair.get('loudness').w, 1);
  const small = arrange(layout, geometry(320, 640, 312));
  assert.equal(small.get('levels').w, 174 / 312);
  assert.equal(small.get('vu').w, 1);
  assert.equal(layout.sizes.narrow.levels.w, .49);
});

test('width and height align independently to nearby dimensions and edges in pixels', () => {
  const grid = geometry(1220, 833, 1200);
  const sizes = [{ id: 'vu' as const, w: 3.4, h: 25, natural: { w: 3, h: 24 }, right: 6.7, bottom: 54.75 }];
  const raw = { w: 3.45, h: 54.25 };
  assert.deepEqual(snapSize(raw, sizes, grid), { size: { w: 3.4, h: 54.75 }, width: 'vu', height: 'vu' });
  assert.deepEqual(snapSize(raw, sizes, grid, 0).size, raw);
  assert.deepEqual(snapSize({ w: 6.72, h: 24.1 }, sizes, grid).size, { w: 6.7, h: 24 });
  assert.deepEqual(snapSize({ w: 3.49, h: 26.5 }, sizes, grid).size, { w: 3.49, h: 26.5 });
  assert.deepEqual(snapSize({ w: 20, h: 2 }, [], grid).size, { w: 12, h: 21 });
});

test('meter stacks fit a tall neighbor, split, resize, hide, persist and detach independently', t => {
  const prev = Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  t.after(() => {
    if (prev) Object.defineProperty(globalThis,'localStorage',prev);
    else Reflect.deleteProperty(globalThis,'localStorage');
  });
  const grid = geometry(1280,525);
  let layout = defaultLayout();
  const first = ['spread','dynamics','history','loudness','vu'] as const;
  const hidden = meterIds.filter(id => !first.some(f=>f===id));
  layout.order = [...first,...hidden];
  layout.hidden = hidden;
  layout.sizes.wide = {spread:{w:2.55,h:56},dynamics:{w:3.7,h:29},history:{w:5.75,h:56}};
  const plan = () => planMeters(layout,grid);
  assert.equal(dropZone(.15,.25),'move');
  assert.equal(dropZone(.5,.25),'above');
  assert.equal(dropZone(.55,.75),'below');
  const original = plan().get('spread');
  layout = placeMeter(layout,grid,plan(),'loudness','dynamics','below');
  assert.deepEqual(plan().get('spread'),original);
  assert.equal(plan().get('loudness').y,28);
  assert.equal(plan().get('dynamics').h,28);
  assert.equal(plan().get('history').y,0);
  assert.equal(planMeters(layout,geometry(390,700)).get('loudness').stack.length,1);
  layout = sizeMeter(layout,grid,plan(),'dynamics',{w:3.25,h:24});
  assert.equal(plan().get('loudness').w,3.25);
  assert.equal(plan().get('loudness').h,32);
  layout = sizeMeter(layout,grid,plan(),'loudness',{w:3.25,h:42});
  assert.equal(plan().get('dynamics').h,24);
  layout = placeMeter(layout,grid,plan(),'vu','loudness','above');
  assert.deepEqual(plan().get('loudness').stack,['dynamics','vu','loudness']);
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{getItem:()=>JSON.stringify(layout)}});
  assert.deepEqual(readLayout().stacks,layout.stacks);
  layout.hidden = [...hidden,'vu'];
  assert.equal(plan().get('loudness').stack.length,2);
  assert.ok(Math.abs(plan().get('loudness').h+plan().get('dynamics').h-66)<1e-7);
  layout.hidden = hidden;
  layout = placeMeter(layout,grid,plan(),'loudness','history','move');
  assert.equal(plan().get('loudness').stack.length,1);
  assert.deepEqual(plan().get('vu').stack,['dynamics','vu']);
});
