import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { wasmKernel, javascriptKernel, HOP_SIZE as H, BINS as B } from './kernel';
import { Frames, batchSize } from '../processors/frames';
import { repair, repairChannels } from '../processors/repair';
import { frequencyToNormalized } from '../spectrogramView';
import { toolsFor } from '../processors/model';
import type { SelectionArea } from '../../store';

const wasm = await readFile(new URL('./kernel.wasm', import.meta.url));
const accelerated = wasmKernel((await WebAssembly.instantiate(wasm)).instance);
const portable = javascriptKernel();
const rate = 48000;
const opt = toolsFor(rate).repair;
const noop = () => {};
const range = (start: number, end: number): SelectionArea => ({
  id: 's',
  type: 'time',
  startX: start / rate,
  endX: end / rate,
  startY: 0,
  endY: 1,
});
const tone = (hz: number) =>
  Float32Array.from({ length: rate }, (_, j) => 0.3 * Math.sin((2 * Math.PI * hz * j) / rate + 0.1));

test('the complex batch FFT round-trips DC, Nyquist, incomplete batches and both file edges', () => {
  for (const kernel of [accelerated, portable])
    for (const spacing of [1, 2, 4] as const)
      for (const length of [1, 563, (batchSize * H) / spacing + 57]) {
        const hop = H / spacing,
          half = B / spacing;
        const frames = new Frames(kernel, spacing);
        const x = Float32Array.from({ length }, (_, j) => 0.5 + Math.sin(0.37 * j) + (j % 2 ? 1 : -1));
        const y = new Float32Array(length);
        for (let center = -hop; center < length + half; center += hop * batchSize) {
          const count = Math.min(batchSize, Math.ceil((length + half - center) / hop));
          frames.read(x, center, count);
          frames.add(y, center, count);
        }
        assert.ok(y.every((v, i) => Math.abs(v - x[i]) < 1e-6));
      }
});

test('time repair restores even sub-frame gaps, preserving every other sample and partial strength', () => {
  const ref = tone(431.23);
  const gaps = [
    [6123, 6124],
    [12288, 12294],
    [18000, 18121],
    [26394, 28610],
    [39000, 42000],
  ];
  const x = ref.slice();
  for (const [a, b] of gaps) x.fill(0, a, b);
  const region = { selections: gaps.map(([a, b]) => range(a, b)), inverted: false };
  const y = repair(x, rate, opt, region, noop, accelerated);
  const half = repair(x, rate, { ...opt, strength: 50 }, region, noop, accelerated);
  assert.ok(y.every((v, i) => Math.abs(v - ref[i]) < 0.0002));
  assert.ok(y.every((v, i) => ref[i] !== x[i] || v === x[i]));
  assert.ok(half.every((v, i) => Math.abs(v - (x[i] + y[i]) * 0.5) < 1e-7));
});

test('inverted full-band repairs use only clean context, including one-sided gaps', () => {
  const ref = tone(631.19);
  const x = ref.slice().fill(1.3, 0, 3150).fill(-1, 39300);
  for (const kernel of [portable, accelerated]) {
    const y = repair(x, rate, opt, { selections: [range(3150, 39300)], inverted: true }, noop, kernel);
    assert.deepEqual(y.subarray(3150, 39300), ref.subarray(3150, 39300));
    assert.ok(y.every((v, i) => Math.abs(v - ref[i]) < 0.0005));
  }
});

test('a narrow vertical repair suppresses a whistle across the file, leaving a distant tone intact', () => {
  const ref = tone(646),
    whistle = tone(4207);
  const x = ref.map((v, i) => v + whistle[i]);
  const selection: SelectionArea = {
    ...range(0, rate),
    type: 'frequency',
    startY: frequencyToNormalized(4310, rate),
    endY: frequencyToNormalized(4100, rate),
  };
  const region = { selections: [selection], inverted: false };
  const y = repair(x, rate, opt, region, noop, accelerated);
  const z = repair(x, rate, opt, region, noop, portable);
  const power = y.reduce((sum, v, i) => sum + (v - ref[i]) ** 2, 0);
  assert.ok(power < 0.002 * whistle.reduce((sum, v) => sum + v * v, 0));
  assert.ok(y.every((v, i) => Math.abs(v - z[i]) < 1e-5));
});

test('time repair carries phase through pitch glides and respects the level and polarity of a stereo take', () => {
  for (const sr of [8000, 44100, 48000, 96000, 192000]) {
    const n = Math.round(sr * 0.025),
      start = Math.round(sr * 0.1),
      end = start + n;
    const harmonics = [1, 0.6, 0.36, 0.12, 0.11, 0.13, 0.4, 0.11, 0.09, 0.06];
    const ref = Float32Array.from({ length: 2 * start + n }, (_, j) => {
      const t = (j - start - n * 0.5) / sr;
      const q = 2 * Math.PI * (0.192 + 182 * (1 + 0.7 * t) * t);
      return harmonics.reduce((sum, v, k) => sum + 0.25 * v * Math.sin((k + 1) * q + k), 0) * Math.exp(t * 2);
    });
    const region = { selections: [range((start * rate) / ref.length, (end * rate) / ref.length)], inverted: false };
    const left = ref.slice().fill(0.9, start, end),
      right = ref.map((v) => -0.41 * v).fill(0.71, start, end);
    const [l, r] = repairChannels([left, right], sr, opt, region, noop, accelerated);
    let power = 0,
      error = 0;
    for (let j = start; j < end; j++) {
      power += ref[j] ** 2;
      error += (l[j] - ref[j]) ** 2;
      assert.ok(Math.abs(r[j] + 0.41 * l[j]) < 1e-5);
    }
    assert.ok(error < power * 0.005, sr + ' Hz error ' + error / power);
    for (const [source, output] of [
      [left, l],
      [right, r],
    ]) {
      assert.deepEqual(source.subarray(0, start), output.subarray(0, start));
      assert.deepEqual(source.subarray(end), output.subarray(end));
    }
  }
});

test('a short repair near a bass zero crossing retains the crest and a real pause stays silent', () => {
  for (const hz of [20, 50, 110, 190, 260]) {
    const ref = tone(hz);
    const n = 96;
    const start = Math.round(rate * 0.5),
      end = start + n;
    const region = { selections: [range(start, end)], inverted: false };
    const x = ref.slice().fill(0, start, end);
    const y = repair(x, rate, opt, region, noop, accelerated);
    const peak = y.subarray(start, end).reduce((v, s, j) => Math.max(v, Math.abs(s - ref[start + j])), 0);
    assert.ok(peak < 0.003, hz + ' Hz peak error ' + peak);
  }
  const x = tone(163).fill(0, 23000, 25000).fill(0.8, 23500, 24500);
  const region = { selections: [range(23500, 24500)], inverted: false };
  const [left, right] = repairChannels([x, new Float32Array(rate)], rate, opt, region, noop, accelerated);
  assert.ok(left.subarray(23000, 25000).every((v) => v === 0));
  assert.ok(right.every((v) => v === 0));
});
