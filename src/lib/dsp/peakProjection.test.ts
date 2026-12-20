import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { declip } from '../processors/dynamics';
import { PeakCache } from '../processors/peakCache';
import { toolsFor } from '../processors/model';
import { wasmKernel } from './kernel';

const kernel = wasmKernel(
  (await WebAssembly.instantiate(await readFile(new URL('./kernel.wasm', import.meta.url)))).instance,
);
const rate = 48000;
const options = toolsFor(rate).declip;
const flatten = (x: Float32Array) => x.map((v) => Math.min(1, Math.max(-1, v)));
const loss = (x: Float32Array, y: Float32Array) => x.reduce((a, v, i) => a + (v - y[i]) ** 2, 0);

test('spectral peak reconstruction keeps intact samples, block boundaries and the portable path consistent', () => {
  const original = Float32Array.from({ length: 98304 }, (_, j) => {
    const i = j - 65536;
    return (
      0.883 * Math.cos(i * 0.02314) +
      0.31 * Math.cos(3.14 * i * 0.02314) +
      0.16 * Math.cos(12.15 * i * 0.02314) +
      0.093 * Math.cos(0.344 * i) +
      0.025 * Math.sin(i * i * 0.01)
    );
  });
  const clipped = flatten(original);
  const restored = clipped.slice(),
    portable = clipped.slice(),
    shifted = clipped.slice(32768);
  declip([restored], rate, options, undefined, undefined, kernel);
  declip([portable], rate, options);
  declip([shifted], rate, options, undefined, undefined, kernel);
  assert.ok(loss(original, restored) < 0.09 * loss(original, clipped));
  assert.ok(restored.every((v, i) => Math.abs(clipped[i]) === 1 || v === original[i]));
  assert.ok(restored.every((v, i) => Math.abs(v - portable[i]) < 0.00004));
  assert.deepEqual(restored.subarray(49152, 81920), shifted.subarray(16384, 49152));
});

test('an intact correlated stereo channel can supply the missing peak without importing unrelated material', () => {
  const original = Float32Array.from({ length: 9000 }, (_, j) => {
    const i = j - 4096;
    return 0.07 * Math.cos(0.035 * i) + 0.08 * Math.sin(0.22 * i) + 1.47 * Math.exp((-i * i) / 510);
  });
  const clipped = flatten(original);
  const reference = clipped.slice();
  declip([reference], rate, options, undefined, undefined, kernel);
  for (const c of [0, 1])
    for (const factor of [0.55, -0.5]) {
      const guide = original.map((v) => v * factor);
      const channels = c ? [guide.slice(), clipped.slice()] : [clipped.slice(), guide.slice()];
      const { trace } = declip(channels, rate, options, undefined, undefined, kernel);
      assert.ok(channels[c].every((v, i) => Math.abs(v - original[i]) < 2e-6));
      assert.deepEqual(channels[1 - c], guide);
      assert.ok(!(c ? trace.values : trace.right).some(Boolean));
    }
  const unrelated = original.map((_, i) => 0.43 * Math.sin(0.038 * i));
  const out = clipped.slice();
  declip([out, unrelated], rate, options, undefined, undefined, kernel);
  assert.deepEqual(out, reference);
});

test('De-clip strength reuses only the same detection settings and recording and honours the cache cap', () => {
  const a = Float32Array.from(
    { length: 24000 },
    (_, j) => 0.91 * Math.sin(0.104 * j) + 0.29 * Math.cos(0.32 * j) + 0.22 * Math.sin(0.039 * j),
  );
  const source = flatten(a);
  const settings = toolsFor(rate).declip;
  let calls = 0;
  const counting = {
    ...kernel,
    peakProjection(lags: number, floor: number) {
      calls++;
      kernel.peakProjection(lags, floor);
    },
  };
  const process = (cache: PeakCache, revision: number, threshold: number, strength: number, hit: boolean) => {
    const option = { ...settings, threshold, strength };
    const dry = revision === 1 ? source.slice() : source.map((x) => -x);
    const expected = dry.slice(),
      hot = dry.slice();
    const refWrites: number[] = [],
      writes: number[] = [];
    const ref = declip([expected], rate, option, undefined, (i) => refWrites.push(i), kernel);
    calls = 0;
    const result = cache.process(revision, [hot], rate, option, undefined, (i) => writes.push(i), counting);
    assert.equal(calls === 0, hit);
    assert.deepEqual(result, ref);
    assert.deepEqual(hot, expected);
    assert.deepEqual(writes, refWrites);
  };
  const cache = new PeakCache();
  process(cache, 1, -0.3, 50, false);
  process(cache, 1, -0.3, 1, true);
  process(cache, 1, -0.3, 0, true);
  process(cache, 1, -0.3, 100, true);
  process(cache, 1, -2, 70, false);
  process(cache, 2, -2, 70, false);
  cache.clear();
  process(cache, 2, -2, 70, false);
  const small = new PeakCache(0);
  process(small, 2, -2, 70, false);
  process(small, 2, -2, 80, false);
});

test('the pruned inverse keeps the complete correlation prefix at every radix boundary', () => {
  const hop = 512,
    size = 2048 + 3 * hop;
  for (let i = 0; i < size; i++)
    kernel.input[i] = Math.cos(i * i * 0.017) * 0.045 + Math.sin(i * 0.182 + Math.sin(i * 0.07));
  kernel.peakProjection(hop, 0.000025);
  const full = kernel.output.slice(0, size + 4 * hop);
  for (const lags of [1, 2, 7, 8, 9, 31, 32, 33, 127, 128, 129, 192, 511]) {
    kernel.output.fill(NaN, 0, full.length);
    kernel.peakProjection(lags, 0.000025);
    assert.deepEqual(kernel.output.subarray(0, size), full.subarray(0, size));
    for (let j = 0; j < 4; j++) {
      const source = size + j * hop,
        start = size + j * lags;
      assert.deepEqual(kernel.output.subarray(start, start + lags), full.subarray(source, source + lags));
    }
  }
});
