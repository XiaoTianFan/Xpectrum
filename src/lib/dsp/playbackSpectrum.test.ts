import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spectrumTrace } from '../playbackSpectrum';

test('editor spectrum combines channel power, calibrates Blackman bins and releases at 90 dB/s', () => {
  const trace = spectrumTrace(48000, 8192, 20, 24000, 250);
  const bins = new Float32Array(4096).fill(-Infinity);
  const empty = bins.slice();
  assert.ok(trace(empty, empty, 1).every((v) => v === -90));
  bins[128] = 20 * Math.log10(0.21);
  bins[512] = 20 * Math.log10(0.21) - 12;
  const levels = trace(bins, bins, 0.04);
  const at = (bin: number) => Math.floor((Math.log((bin * 48000) / 8192 / 20) / Math.log(1200)) * 250);
  assert.ok(Math.abs(levels[at(128)]) < 0.001);
  assert.ok(Math.abs(levels[at(512)] + 12) < 0.001);
  assert.ok(Math.abs(trace(empty, bins, 0.1)[at(128)] + 3.0103) < 0.001);
  assert.ok(Math.abs(trace(empty, empty, 0.1)[at(128)] + 12.0103) < 0.001);
  assert.ok(trace(empty, empty, 1).every((v) => v === -90));
});
