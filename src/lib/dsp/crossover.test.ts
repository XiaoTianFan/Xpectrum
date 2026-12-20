import { test } from 'node:test';
import assert from 'node:assert/strict';
import { image } from '../processors/dynamics';
import { lowBand } from '../processors/lowBand';
import { toolsFor } from '../processors/model';
import { applyWidths, defaultWidths, widthAt } from '../processors/stereoWidth';

test('pan and width commute with switching to uniform multiband settings', () => {
  const fs = 48000;
  const base = toolsFor(fs).image;
  const fresh = () => [Float32Array.of(0.7, 0.1, -0.2), Float32Array.of(-0.32, 1.5, 0.3)];
  for (const pan of [-90, -51, 0, 30, 90])
    for (const width of [0, 40, 100, 167, 200]) {
      const options = { ...base, pan, width, bands: defaultWidths(fs, width) };
      const basic = image(fresh(), fs, options);
      const advanced = image(fresh(), fs, { ...options, advanced: true });
      assert.deepEqual(basic, advanced);
      if (!width) assert.deepEqual(basic[0], basic[1]);
      if (Math.abs(pan) === 90 && width === 100) assert.ok(basic[pan === 90 ? 0 : 1].every((v) => !v));
    }
});

test('the crossover follows its plotted width through both cut edges of a periodic bass note', () => {
  for (const fs of [8000, 44100, 48000, 96000, 192000]) {
    const bands = defaultWidths(fs);
    bands[0].width = 0;
    bands[1].hz = 20;
    bands[1].width = 160;
    const hz = 40;
    const mono = Float32Array.from({ length: Math.round(0.63 * fs) + 3 }, (_, j) =>
      Math.cos((2 * Math.PI * hz * j) / fs + 0.6),
    );
    const left = mono.slice(),
      right = mono.map((v) => -v);
    applyWidths(left, right, fs, bands);
    const width = widthAt(bands, hz, fs) / 100;
    for (let j = 0; j < left.length; j++) {
      assert.ok(Math.abs(left[j] - mono[j] * width) < 2e-5);
      assert.equal(left[j], -right[j]);
    }
  }
});

test('low-band analysis uses mean-square power for full and partial hops spanning a block', () => {
  const fs = 48000;
  const x = Float32Array.from({ length: 268357 }, (_, j) => 0.5 * Math.cos((Math.PI * j) / 6));
  const { low, upper, step } = lowBand(x, fs, 240, 19);
  assert.ok(low.every((v) => Math.abs(v) < 1e-5));
  for (let k = 0; k < upper.length; k++) {
    const frame = x.subarray(k * step, (k + 1) * step);
    const power = frame.reduce((s, v) => s + v * v, 0) / frame.length;
    assert.ok(Math.abs(upper[k] - power) < 1e-6);
  }
});

test('the same boundary continuation survives an in-place edit ending one sample after a block', () => {
  const fs = 48000;
  const n = 131073;
  const left = Float32Array.from(
    { length: n },
    (_, j) => 0.31 * Math.cos(j * 0.4023) + 0.69 * Math.sin(j * 0.0538 + 0.001 * Math.sin(j)),
  );
  const bands = defaultWidths(fs);
  bands[1].hz = 1100;
  bands[1].width = 10;
  const cut = left.slice(40000);
  applyWidths(
    left,
    left.map((v) => -v),
    fs,
    bands,
  );
  applyWidths(
    cut,
    cut.map((v) => -v),
    fs,
    bands,
  );
  for (let j = n - 1024; j < n; j++) assert.ok(Math.abs(left[j] - cut[j - 40000]) < 1e-6);
  for (const n of [1, 2, 5, 37, 240, 4051]) {
    const impulse = Float32Array.from({ length: n }, (_, j) => +(j === n - 1));
    const other = impulse.map((v) => -v);
    applyWidths(impulse, other, fs, bands);
    assert.ok(impulse.every((v, j) => v === -other[j] && Math.abs(v) < 2));
  }
});
