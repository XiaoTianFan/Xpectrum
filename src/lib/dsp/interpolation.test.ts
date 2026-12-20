import { test } from 'node:test';
import assert from 'node:assert/strict';
import { declip } from '../processors/dynamics';
import { declick } from '../processors/restore';
import { toolsFor } from '../processors/model';

const sr = 48000;
const tools = toolsFor(sr);
function error(x: Float32Array, y: Float32Array) {
  let sum = 0;
  for (let i = 0; i < x.length; i++) sum += (x[i] - y[i]) ** 2;
  return sum;
}

test('De-clip never mistakes low-frequency curvature or equal, repeated maxima for clipping', () => {
  for (const rate of [44100, 48000, 96000])
    for (const hz of [33, 80, 1000, 5000]) {
      const x = Float32Array.from({ length: rate }, (_, i) => 0.99 * Math.sin((2 * Math.PI * hz * i) / rate + 0.01));
      const y = x.slice();
      const { trace } = declip([y], rate, tools.declip);
      assert.deepEqual(y, x);
      assert.ok(!trace.values.some(Boolean));
    }
});

test('De-clip restores the actual plateau only, including a plateau across a processing boundary', () => {
  const original = Float32Array.from(
    { length: 90000 },
    (_, i) => 1.21 * Math.cos((2 * Math.PI * 427 * (i - 65536)) / sr),
  );
  const damaged = original.map((v) => Math.max(-0.9, Math.min(0.9, v)));
  const y = damaged.slice();
  const settings = { ...tools.declip, threshold: -3 };
  declip([y], sr, settings);
  assert.ok(y.every((v, i) => damaged[i] !== original[i] || v === original[i]));
  assert.ok(Math.abs(y[65536] - 1.21) < 1e-4);
  assert.ok(error(original, y) < 0.02 * error(original, damaged));
  const half = damaged.slice();
  declip([half], sr, { ...settings, strength: 50 });
  assert.ok(y.every((v, i) => Math.abs(half[i] - (v + damaged[i]) * 0.5) < 1e-6));
});

test('De-clip remains bounded with multiple damaged harmonics and one-LSB dither', () => {
  const original = Float32Array.from({ length: sr }, (_, i) => 1.04 * Math.cos(0.06 * i) + 0.21 * Math.sin(0.126 * i));
  const damaged = original.map((v, i) => (Math.abs(v) > 1 ? Math.sign(v) * (1 + ((i % 3) - 1) / 32768) : v));
  const y = damaged.slice();
  declip([y], sr, tools.declip);
  assert.ok(error(original, y) < 0.25 * error(original, damaged));
  assert.ok(y.every((v, i) => Math.abs(v) <= 2.26 && Math.abs(v) >= Math.abs(damaged[i])));
});

test('De-click matches the full width of a DC pop and preserves the audio underneath', () => {
  const x = Float32Array.from({ length: sr }, (_, i) => 0.15 * Math.sin(0.076 * i) + 0.04 * Math.sin(0.6 * i));
  for (const n of [1, 5, 30, 90]) {
    const start = 11317;
    const bad = x.map((v, i) => (i >= start && i < start + n ? v + 0.65 : v));
    const { samples, count } = declick(bad, sr, tools.declick);
    assert.equal(count, 1);
    assert.ok(error(x, samples) < 0.0001 * error(x, bad));
    assert.deepEqual(samples.subarray(0, start), x.subarray(0, start));
    assert.deepEqual(samples.subarray(start + n), x.subarray(start + n));
  }
});

test('De-click handles irregular and ringing clicks but leaves sustained steps and tonal attacks intact', () => {
  const clean = Float32Array.from({ length: sr }, (_, i) => Math.min(1, i / 120) * 0.18 * Math.sin(0.124 * i));
  const bad = clean.slice();
  for (let j = 0; j < 32; j++) bad[16611 + j] += 0.6 * Math.exp(-j / 5) * Math.cos(2.34 * j);
  for (let j = 0; j < 12; j++) bad[8494 + j] += 0.43 * Math.sin(2.1 * j * j);
  assert.ok(error(clean, declick(bad, sr, tools.declick).samples) < 0.025 * error(clean, bad));
  for (const signal of [clean, new Float32Array(5000).fill(0.6, 300, 4500), new Float32Array(6)]) {
    assert.deepEqual(declick(signal, sr, tools.declick).samples, signal);
  }
});
