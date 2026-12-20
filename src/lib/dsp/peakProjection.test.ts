import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { declip } from '../processors/dynamics';
import { scanPeaks } from '../processors/peakRepair';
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

test('an isolated plateau gets both staggered fits at each SIMD boundary and in the partial last group', () => {
  for (const center of [2560, 3072, 4096, 7687]) {
    const original = Float32Array.from({ length: 8139 }, (_, j) => {
      const t = j - center;
      return 0.18 * Math.cos(t * 0.032) + 0.13 * Math.cos(t * 0.185) + 1.33 * Math.exp((-t * t) / 333);
    });
    const clipped = flatten(original);
    const fast = clipped.slice(),
      portable = clipped.slice();
    let calls = 0;
    const counted = {
      ...kernel,
      peakProjection(lags: number, floor: number) {
        calls++;
        kernel.peakProjection(lags, floor);
      },
    };
    declip([fast], rate, options, undefined, undefined, counted);
    declip([portable], rate, options);
    assert.ok(calls >= 2 && calls <= 4);
    assert.ok(loss(original, fast) < 0.25 * loss(original, clipped));
    assert.ok(fast.every((v, i) => Math.abs(v - portable[i]) < 4e-5));
  }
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

test('De-clip strength reuses only equivalent fits from the same recording and honours the cache cap', () => {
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
  process(cache, 1, -2, 70, true);
  process(cache, 2, -2, 70, false);
  cache.clear();
  process(cache, 2, -2, 70, false);
  const small = new PeakCache(0);
  process(small, 2, -2, 70, false);
  process(small, 2, -2, 80, false);
});

test('the pruned inverse keeps the complete correlation prefix at every radix boundary', () => {
  const hop = 512,
    size = 2048 + 6 * hop;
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

test('threshold and plateau previews refresh just the affected blocks, including their overlap', () => {
  const size = 65536;
  const original = Float32Array.from(
    { length: 4 * size + 33 },
    (_, i) => 0.94 * Math.cos(0.092 * (i - size)) + 0.36 * Math.cos(0.21 * (i - size)) + 0.13 * Math.sin(0.48 * i),
  );
  const left = flatten(original);
  // Change the clip level only in the interior of one block.
  for (let i = 2 * size + 16000; i < 3 * size - 16000; i++) left[i] = Math.max(-0.83, Math.min(0.83, left[i]));
  const right = flatten(original.map((v, i) => v * 0.83 + 0.32 * Math.sin(i * 0.375)));
  let calls = 0;
  const counted = {
    ...kernel,
    peakProjection(lags: number, floor: number) {
      calls++;
      kernel.peakProjection(lags, floor);
    },
  };
  for (const pages of [128, 1]) {
    const cache = new PeakCache(pages);
    const verify = (threshold: number, maxMs: number, strength: number) => {
      const settings = { ...options, threshold, maxMs, strength };
      const fresh = [left.slice(), right.slice()],
        cached = [left.slice(), right.slice()];
      const ref = declip(fresh, rate, settings, undefined, undefined, kernel);
      calls = 0;
      const out = cache.process(738, cached, rate, settings, undefined, undefined, counted);
      assert.equal(loss(cached[0], fresh[0]) + loss(cached[1], fresh[1]), 0);
      assert.deepEqual(out, ref);
      return calls;
    };
    const initial = verify(-0.2, 4, 100);
    const changed = verify(-2.1, 4, 74);
    assert.ok(changed > 0);
    const repeat = verify(-2.1, 4, 35);
    if (pages === 128) {
      assert.equal(repeat, 0);
      assert.ok(changed < initial);
      assert.equal(verify(-2.1, 14, 70), 0);
    } else assert.ok(repeat > 0);
    verify(-2.1, 0.1, 31);
    verify(-10, 0.4, 85);
    verify(-0.2, 4, 45);
  }
  const a = [left.slice(), right.slice()],
    b = [right.slice(), left.slice()];
  const settings = { ...options, threshold: -2.1 };
  declip(a, rate, settings, undefined, undefined, kernel);
  declip(b, rate, settings, undefined, undefined, kernel);
  assert.equal(loss(a[0], b[1]) + loss(a[1], b[0]), 0);
});

test('an indexed preview keeps dithered plateaus, single-sample hits and the last partial block', () => {
  const cache = new PeakCache();
  let seed = 341;
  const jitter = () => (((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 2) / 32768;
  const dry = Float32Array.from(
    { length: 65536 + 819 },
    (_, i) => Math.sin(0.18 * i) * 1.29 + 0.11 * Math.sin(0.0991 * i),
  );
  const base = flatten(dry);
  for (let source = 1; source <= 2; source++) {
    const x = source === 1 ? base : base.map((v) => v + jitter());
    for (const threshold of [0, -0.01, -0.25, -1, -18, 0]) {
      const a = x.slice(),
        b = x.slice(),
        opt = { ...options, threshold };
      const ref = declip([a], rate, opt, undefined, undefined, kernel);
      const out = cache.process(source, [b], rate, opt, undefined, undefined, kernel);
      assert.equal(loss(a, b), 0);
      assert.deepEqual(out, ref);
    }
  }
  assert.throws(() => cache.process(3, [dry, dry.subarray(1)], rate, options), /same length/);
});

test('changing the guide eligibility invalidates a cached estimate even with the same plateau locations', () => {
  const original = Float32Array.from(
    { length: 12000 },
    (_, i) => 0.95 * Math.sin(0.032 * i) + 0.32 * Math.cos(0.22 * i) + 0.112 * Math.cos(0.359 * i),
  );
  const left = flatten(original),
    right = original.map((v) => -0.58 * v);
  const cache = new PeakCache();
  for (const threshold of [-0.25, -6, -6, -0.1]) {
    const opt = { ...options, threshold };
    const fresh = [left.slice(), right.slice()],
      cached = [left.slice(), right.slice()];
    declip(fresh, rate, opt, undefined, undefined, kernel);
    cache.process(3, cached, rate, opt, undefined, undefined, kernel);
    assert.equal(loss(fresh[0], cached[0]) + loss(fresh[1], cached[1]), 0);
    if (threshold === -6) assert.ok(loss(original, cached[0]) > 0.00001);
    else assert.ok(loss(original, cached[0]) < 0.000001);
  }
});

test('De-clip verifies both shoulders before extrapolating a low note with upper harmonics', () => {
  for (const [sr, hz] of [
    [44100, 81],
    [96000, 121],
    [192000, 317],
  ]) {
    const original = Float32Array.from({ length: Math.ceil(sr * 0.19) }, (_, i) => {
      const phase = (2 * Math.PI * hz * i) / sr + 0.8421;
      return 1.47 * (Math.sin(phase) + 0.06 * Math.cos(4 * phase) + 0.03 * Math.sin(5 * phase));
    });
    const clipped = flatten(original);
    const rebuilt = clipped.slice();
    declip([rebuilt], sr, { ...options, maxMs: 20 }, undefined, undefined, kernel);
    assert.ok(loss(original, rebuilt) < 0.1 * loss(original, clipped), 'Unexpected peak growth at ' + hz + ' Hz');
    assert.ok(rebuilt.every((v, i) => Math.abs(clipped[i]) === 1 || v === clipped[i]));
  }
});

test('wide-baseline pitch fitting resolves 16-bit bass curvature at high sample rates', () => {
  for (const [sr, hz] of [
    [44100, 50],
    [96000, 80],
    [192000, 25],
  ]) {
    const original = Float32Array.from(
      { length: Math.round((12 * sr) / hz) },
      (_, i) => 1.94 * Math.sin((2 * Math.PI * hz * i) / sr + 0.001),
    );
    const clipped = flatten(original.map((s) => Math.round(s * 32768) / 32768));
    const rebuilt = clipped.slice();
    declip([rebuilt], sr, { ...options, maxMs: 20 }, undefined, undefined, kernel);
    assert.ok(
      loss(original, rebuilt) < 0.00001 * loss(original, clipped),
      'Low-frequency prediction lost precision at ' + sr + ' Hz',
    );
    assert.ok(rebuilt.every((v, i) => Math.abs(clipped[i]) === 1 || v === clipped[i]));
  }
});

test('peak survey preserves single hits, jitter and repeated extrema at chunk seams and partial vectors', () => {
  assert.ok(kernel.peakSurvey);
  const block = kernel.input.length - 8;
  for (let tail = 0; tail < 8; tail++) {
    const x = Float32Array.from(
      { length: 2 * block + tail },
      (_, i) => (i < block / 2 ? 0.72 : 0.96) * Math.sin(i * 0.03),
    );
    x.fill(0.8, 7, 25);
    x.fill(-0.81, 44, 89);
    x.fill(1, block - 2, block + 2);
    x.fill(-1, 2 * block - 3, x.length);
    x.set([0.01, 1, 0.01, 0.99, 0.99009, 0.98995, 0.1], block + 52);
    const ref = scanPeaks(x, x.length);
    const measured = scanPeaks(x, x.length, kernel);
    const { positions, ...summary } = measured;
    const { positions: expected, ...stats } = ref;
    assert.deepEqual(summary, stats);
    assert.equal(summary.positive, 3);
    assert.equal(summary.negative, tail + 2);
    const candidates = new Set(positions);
    for (const at of expected!) assert.ok(candidates.has(at), 'Missed candidate at ' + at);
    for (const at of [block - 2, block + 53, block + 55, 2 * block - 3]) assert.ok(candidates.has(at));
    assert.equal(scanPeaks(x, 2, kernel).positions, undefined);
    const blank = new Float32Array(tail);
    assert.deepEqual(scanPeaks(blank, 12, kernel), scanPeaks(blank, 12));
  }
});

test('a paired peak fit reproduces separate scalar fits with mixed widths, incomplete edges and early stops', () => {
  const pair = kernel.peakPair!;
  assert.ok(pair);
  let used = 0;
  const paired = {
    ...kernel,
    peakPair: {
      ...pair,
      fit(...args: Parameters<typeof pair.fit>) {
        const fitted = pair.fit(...args);
        used += fitted;
        return fitted;
      },
    },
  };
  const single = { ...kernel, peakPair: undefined };
  for (const sr of [8000, 44100, 48000, 96000, 192000]) {
    const x = Float32Array.from(
      { length: 65536 + 333 },
      (_, i) => 0.47 * Math.cos(i * 0.043) + 0.13 * Math.cos(i * 0.345) + 0.11 * Math.sin(i * i * 0.019),
    );
    for (const at of [3, 512, 920, 1320, 1877, 2119, 2960, 61922, 65531, x.length - 29]) {
      x.fill(1, at, at + (at % 3 ? 15 : 3));
    }
    const y = x.slice();
    const a = declip([x], sr, options, undefined, undefined, paired);
    const b = declip([y], sr, options, undefined, undefined, single);
    assert.deepEqual(a, b);
    assert.deepEqual(x, y);
  }
  assert.ok(used >= 5);
  kernel.input.fill(0, 0, 4000);
  assert.equal(pair.fit(24, 400, 410, 2555, 2580), 0);
});
