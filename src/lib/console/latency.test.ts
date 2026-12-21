import { test } from 'node:test';
import assert from 'node:assert/strict';
import { probe, roundTrip } from './latency';
import { correction, devices } from './devices';

function response(rate: number, first: number, second = first) {
  const { lead, signal, period, frames } = probe(rate);
  const data = Float32Array.from({ length: frames }, (_, j) => 0.0005 * Math.sin(j * 0.071));
  for (const offset of [lead + first, lead + period + second]) {
    for (let j = 1; j < signal.length; j++) data[offset + j] -= 0.18 * (signal[j] + 0.18 * signal[j - 1]);
  }
  return data;
}
test('loopback measures a quiet, filtered, polarity-inverted return in frames', () => {
  for (const rate of [8000, 44100, 48000, 88200, 96000]) {
    for (const offset of [0, 771, Math.floor(0.5 * rate)]) {
      assert.equal(roundTrip(rate, response(rate, offset)), offset);
    }
  }
});
test('loopback declines silence, unrelated tones and unstable round trips', () => {
  const rate = 48000;
  assert.throws(() => roundTrip(rate, new Float32Array(probe(rate).frames)), /No clear/);
  assert.throws(() => roundTrip(rate, new Float32Array(probe(rate).frames).fill(0.03)), /No clear/);
  assert.throws(() => roundTrip(rate, response(rate, 250, 950)), /Inconsistent/);
});
test('measured compensation supersedes the browser estimate only on the calibrated device', () => {
  const io = { ...devices(), loopback: { frames: 736, rate: 48000, label: 'USB' }, offsetMs: 1 };
  const info = { rate: 48000, maxOutput: 2, output: 0.01, label: 'USB' };
  assert.equal(correction(io, info, true), 784);
  assert.equal(correction(io, { ...info, label: 'Built-in' }, true), 528);
  assert.equal(correction(io, info, false), 48);
});
