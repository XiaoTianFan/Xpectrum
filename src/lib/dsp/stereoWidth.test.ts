import { mixChannels } from '../processors/mixing';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { image } from '../processors/dynamics';
import { toolsFor } from '../processors/model';
import { applyWidths, defaultWidths, widthAt } from '../processors/stereoWidth';

const rate = 48000;
const setting = { ...toolsFor(rate).image, advanced: true };
const bands = [
  [0, 0],
  [120, 65],
  [900, 180],
  [4800, 35],
  [13000, 100],
].map(([hz, width]) => ({ hz, width, initialHz: hz }));

test('multiband neutral is sample-exact, including after panning and polarity reversal', () => {
  const input = () => mixChannels([Float32Array.of(0.4, -0.1, 1.2), Float32Array.of(1, -0.3, 0.1)],
    rate, { ...toolsFor(rate).mixing, invertLeft: true, left: -1.5 }).planes;
  const options = { ...setting, pan: 32, bands: defaultWidths(rate) };
  assert.deepEqual(image(input(), rate, options), image(input(), rate, { ...options, advanced: false }));
  const a = image(input(), rate, { ...options, bands: defaultWidths(rate, 0) });
  assert.deepEqual(a[0], a[1]);
  assert.deepEqual(
    image(input(), rate, { ...options, bands, advanced: false }),
    image(input(), rate, { ...options, advanced: false }),
  );
});

test('post-pan mid is unchanged and measured side follows the graph, including each crossover', () => {
  for (const rate of [44100, 48000, 96000]) {
    for (const hz of [32, 120, 350, 900, 1900, 4800, 8500, 13000, 18000]) {
      const input = Float32Array.from({ length: rate / 2 }, (_, i) => 0.4 * Math.sin((2 * Math.PI * hz * i) / rate));
      const left = input.slice(),
        right = input.map((v) => -0.5 * v);
      applyWidths(left, right, rate, bands);
      const multiplier = widthAt(bands, hz, rate) / 100;
      for (let i = Math.ceil(rate / 8); i < (3 * rate) / 8; i++) {
        assert.ok(Math.abs(left[i] + right[i] - 0.5 * input[i]) < 1e-6);
        assert.ok(Math.abs(left[i] - right[i] - 1.5 * multiplier * input[i]) < 1e-5);
      }
    }
  }
  assert.equal(widthAt(bands, 0, rate), 0);
  assert.equal(widthAt(bands, rate / 2, rate), 100);
});

test('overlap keeps long edits seamless across block boundaries and a short final tail', () => {
  const n = 2 * 131072 + 11;
  const opt = [...bands, { hz: 21000, initialHz: 21000, width: 160 }];
  opt[1] = { ...opt[1], hz: 20 };
  const a = Float32Array.from({ length: n }, (_, i) => Math.cos(i * 0.013) + 0.33 * Math.sin(i * 2.72));
  const b = a.map((v) => -v);
  const start = 71000;
  const ref = a.slice(start),
    other = b.slice(start);
  applyWidths(ref, other, rate, opt);
  applyWidths(a, b, rate, opt);
  for (let i = 100000; i < n; i++) {
    assert.ok(Math.abs(a[i] - ref[i - start]) < 1e-5);
    assert.equal(a[i], -b[i]);
  }
});
