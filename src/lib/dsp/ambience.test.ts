import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { wasmKernel } from './kernel';
import { PcmAudio } from './pcm';
import { repairChannels, type Region } from '../processors/repair';
import { copyForWorker } from '../processors/transfer';
import { toolsFor } from '../processors/model';
import { installEdit, localEdit } from '../processors/localEdit';
import { Frames } from '../processors/frames';
import { fillAmbience } from '../processors/ambience';

const kernel = wasmKernel(
  (await WebAssembly.instantiate(await readFile(new URL('./kernel.wasm', import.meta.url)))).instance,
);
const rate = 48000,
  length = rate * 6,
  start = 110244,
  end = start + 9600;
const options = toolsFor(rate).repair;
const region: Region = {
  selections: [{ type: 'time', id: 'noise', startX: start / length, endX: end / length, startY: 0, endY: 1 }],
  inverted: false,
};
const noop = () => {};
function bed(seed: number) {
  return Float32Array.from({ length }, () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return (seed / 2 ** 32 - 0.5) * 0.06;
  });
}
function compare(a: Float32Array, b: Float32Array, offset = 0) {
  let xx = 0,
    yy = 0,
    xy = 0;
  for (let j = start + 20; j < end - 20; j++) {
    const x = a[j],
      y = b[j + offset];
    xx += x * x;
    yy += y * y;
    xy += x * y;
  }
  return { db: 10 * Math.log10(xx / yy), correlation: xy / Math.sqrt(xx * yy) };
}

test('stationary room tone retains level and stereo timing without synthesizing into an unused channel', () => {
  const left = bed(155),
    other = bed(291);
  const right = left.map((v, j) => 0.6 * v + 0.8 * other[j]);
  const late = left.map((_, j) => -(left[j - 3] ?? 0) * 0.4);
  const input = [left, right, late, new Float32Array(length)].map((x) => x.slice().fill(0.91, start, end));
  for (const target of [kernel, undefined]) {
    const [l, r, d, s] = repairChannels(input, rate, options, region, noop, target);
    assert.ok(Math.abs(compare(l, left).db) < 0.6);
    assert.ok(Math.abs(compare(r, right).db) < 0.6);
    assert.ok(Math.abs(compare(l, r).correlation - 0.6) < 0.06);
    assert.ok(compare(l, d, 3).correlation < -0.99);
    assert.ok(s.every((v) => v === 0));
    assert.deepEqual(l.slice(0, start), left.slice(0, start));
    assert.deepEqual(l.slice(end), left.slice(end));
    assert.ok(Math.abs(compare(l, l, 512).correlation) < 0.06);
  }
});

test('a noise repair is repeatable across worker crops, selection contents, preview and partial strength', async () => {
  const dry = bed(877);
  const source = PcmAudio.fromChannels([dry.slice().fill(0, start, end)], rate);
  const plan = localEdit('repair', region, length, rate);
  assert.ok(plan && plan.size < length / 10);
  const window = await copyForWorker(source, new AbortController().signal, plan);
  const preview = repairChannels(window, rate, options, region, noop, kernel, plan);
  const result = installEdit(source, plan, preview).read(0);
  const [full] = repairChannels([dry], rate, options, region, noop, kernel);
  const [blend] = repairChannels([source.read(0)], rate, { ...options, strength: 50 }, region, noop, kernel);
  assert.deepEqual(result, full);
  assert.ok(Math.abs(compare(result, dry).db) < 0.5);
  for (let i = start; i < end; i++) assert.equal(blend[i], Math.fround(result[i] / 2));
  assert.ok(source.read(0, start, end - start).every((v) => v === 0));
});

test('noise synthesis declines repeating buzz, an embedded steady note or a sudden level transition on either channel', () => {
  const x = bed(31);
  const f = new Frames(kernel);
  const accepts = (y: Float32Array) =>
    fillAmbience(
      [x, y],
      [x.slice(), y.slice()],
      start,
      end,
      0,
      length,
      () => f,
      () => noop,
    );
  assert.ok(accepts(x));
  assert.ok(!accepts(x.map((_, i) => x[i % 600])));
  assert.ok(!accepts(x.map((v, i) => v + 0.004 * Math.sin((2 * Math.PI * 1001 * i) / rate))));
  assert.ok(!accepts(x.map((v, i) => (i < start ? v : 0.12 * v))));
});
