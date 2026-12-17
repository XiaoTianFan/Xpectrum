import { test } from 'node:test';
import assert from 'node:assert/strict';
import { arrange, defaultLayout, geometry, meterSize, readLayout, reorder, resize } from './layout';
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
