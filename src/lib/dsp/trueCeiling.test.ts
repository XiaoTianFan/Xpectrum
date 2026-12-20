import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { clip } from '../processors/clipper';
import { inspect, scalarDetector, simdDetector } from '../processors/trueCeiling';
import { TruePeak } from '../metering/truePeak';
import { toolsFor } from '../processors/model';

const wasm = await readFile(new URL('./ceiling.wasm', import.meta.url));
const detector = simdDetector((await WebAssembly.instantiate(wasm)).instance);
const opt = { ...toolsFor(48000).clipper, truePeak: true, oversample: false };
const measure = (x: Float32Array) => new TruePeak().push(x, 0, true).hold;
const bounds = (x: Float32Array) => new Float32Array(Math.ceil(x.length / 16));

test('SIMD guard and portable reference agree across partial blocks and short files', () => {
  for (const length of [1, 13, 32, 129, 8193, 16385, 32793]) {
    const x = Float32Array.from({ length }, (_, i) => Math.sin(i * i * 1.785) * (1 + (i % 7) / 10));
    const a = bounds(x),
      b = bounds(x);
    inspect(x, detector, a);
    inspect(x, scalarDetector(), b);
    assert.ok(
      a.every((value, i) => Math.abs(value - b[i]) < 0.000005),
      'length ' + length,
    );
  }
});

test('true peak detects reconstruction overs even with sample oversampling disabled', () => {
  const x = Float32Array.from({ length: 48000 }, (_, i) => (i % 4 < 2 ? 0.79 : -0.79));
  const dry = x.slice();
  clip([dry], 48000, { ...opt, truePeak: false });
  assert.deepEqual(x, dry);
  assert.ok(measure(dry) > 0);
  const result = clip([x], 48000, opt, detector);
  assert.ok(result.trace.values.some(Boolean));
  assert.match(result.note, /Verified .*dBTP/);
  assert.ok(measure(x) <= opt.ceiling);
  assert.ok(result.peak <= opt.ceiling && result.peak > opt.ceiling - 0.2);
});

test('verified hard and soft dBTP ceilings hold on both channels through aggressive clipping', () => {
  for (const rate of [8000, 44100, 48000, 96000])
    for (const soft of [true, false]) {
      const left = Float32Array.from(
        { length: rate + 13 },
        (_, i) => 1.2 * Math.sin(1.92 * i) + 0.4 * Math.sin(0.012 * i * i) + (i % 8192 === 0 ? 4 : 0),
      );
      const right = left.map((v, i) => (i % 6 ? -v / 3 : 1.89 * v));
      for (const ceiling of [-24, -2.3, 0]) {
        const signals = [left.slice(), right.slice()];
        const r = clip(signals, rate, { ...opt, soft, ceiling }, detector);
        for (const x of signals) {
          assert.ok(x.every(Number.isFinite));
          assert.ok(measure(x) <= ceiling);
          assert.ok(x.every((s) => Math.abs(s) <= 10 ** (ceiling / 20) + 1e-7));
        }
        assert.ok(r.peak <= ceiling);
      }
    }
});

test('correction is local and a second pass is not needed by the user', () => {
  const x = Float32Array.from({ length: 30000 }, (_, i) => 0.15 * Math.sin(i * 0.1));
  for (let i = 7950; i < 8260; i++) x[i] = i % 4 < 2 ? 1 : -1;
  const before = x.slice();
  const silent = new Float32Array(x.length);
  const r = clip([x, silent], 44100, opt, detector);
  assert.ok(!r.trace.right.some(Boolean) && r.trace.values.some(Boolean));
  assert.deepEqual(x.slice(0, 7600), before.slice(0, 7600));
  assert.deepEqual(x.slice(8600), before.slice(8600));
  assert.ok(measure(x) <= opt.ceiling);
  const clean = x.slice();
  const result = clip([clean], 44100, opt, detector);
  assert.deepEqual(clean, x);
  assert.match(result.note, /No peaks/);
});

test('skipping quiet bins leaves the exact maximum and every actionable peak intact', () => {
  let seed = 637;
  for (const length of [16, 203, 16384, 16385, 49193]) {
    const x = Float32Array.from({ length }, (_, i) => {
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
      const noise = seed / 2 ** 31 - 1;
      if (i === 844 || i === 16385 || i === length - 2) return 1.04;
      return i % 417 < 19 ? 0.86 * noise : 0.16 * Math.sin(i / 300) + 0.01 * noise;
    });
    const all = bounds(x),
      top = inspect(x, detector, all);
    for (const threshold of [0.12, 0.71, 0.91, 2.1]) {
      const optimized = bounds(x);
      assert.equal(inspect(x, detector, optimized, threshold), top);
      for (let i = 0; i < all.length; i++) if (all[i] >= threshold) assert.equal(optimized[i], all[i]);
    }
  }
});

test('a known linked peak avoids redundant reconstruction but retains all lower limiter triggers', () => {
  const quiet = Float32Array.from({ length: 48000 }, (_, i) => 0.01 * (i % 4 < 2 ? 1 : -1));
  const full = bounds(quiet);
  const top = inspect(quiet, detector, full);
  assert.ok(top > 0.012);
  let work = 0;
  const counted = {
    ...detector,
    measure(count: number) {
      work += count;
      return detector.measure(count);
    },
  };
  for (const known of [0, 0.008, 0.15]) {
    for (const threshold of [0.012, 0.03, Infinity]) {
      const bins = bounds(quiet);
      work = 0;
      assert.equal(inspect(quiet, counted, bins, threshold, undefined, undefined, known), Math.max(top, known));
      if (known === 0.15 && threshold === Infinity) assert.ok(work < 64);
      for (let i = 0; i < full.length; i++) if (full[i] >= threshold) assert.equal(bins[i], full[i]);
    }
  }
});

test('curvature bounds keep every linked envelope peak across staggered blocks and a tighter second scan', () => {
  const length = 2 * 16384 + 59;
  const planes = [0, 1].map((c) =>
    Float32Array.from({ length }, (_, i) => {
      if ([0, 16382, 16385, length - 2].includes(i)) return c ? -0.932 : 0.904;
      if (i > 21000 && i < 27235) return 0;
      return i < 4000 ? 0.47 * Math.cos(i * 0.003) : (c ? 0.33 : 0.27) * Math.sin(1e-4 * i * i);
    }),
  );
  const full = planes.map((x) => {
    const bins = bounds(x);
    inspect(x, detector, bins);
    return bins;
  });
  for (const stride of [1, 3, 6, 24]) {
    const groups = {
      step: stride * 16,
      peaks: new Float32Array(Math.ceil(length / (16 * stride))),
      verifiedAt: Infinity,
    };
    for (const threshold of [0.8, 0.4, 0.1, 0]) {
      for (const x of planes) inspect(x, detector, bounds(x), threshold, undefined, undefined, 0, groups);
      groups.verifiedAt = threshold;
      groups.peaks.forEach((v, i) => {
        let expected = 0;
        for (let j = stride * i; j < Math.min(full[0].length, stride * (i + 1)); j++)
          expected = Math.max(expected, full[0][j], full[1][j]);
        if (expected >= threshold) assert.equal(v, expected);
      });
    }
  }
});
