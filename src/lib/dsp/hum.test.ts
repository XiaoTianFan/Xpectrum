import test from 'node:test';
import assert from 'node:assert/strict';
import { dehum } from '../processors/restore';
import { toolsFor } from '../processors/model';

const tau = 2 * Math.PI;
const noop = () => {};
const energy = (x: Float32Array, ref: Float32Array) => x.reduce((e, v, i) => e + (v - ref[i]) ** 2, 0);

test('hum tracking rejects downsampling images and protects a nearby bass note', () => {
  const rate = 48000;
  const ref = Float32Array.from(
    { length: rate * 4 },
    (_, i) => 0.45 * Math.sin((tau * 3950.9 * i) / rate) + 0.2 * Math.sin((tau * 101.8 * i) / rate),
  );
  const x = ref.map((v, i) => v + 0.05 * Math.sin((tau * 50.62 * i) / rate + 0.73));
  const { planes, hum } = dehum([x], rate, toolsFor(rate).dehum, noop);
  assert.ok(hum.frequencies.every((v) => Math.abs(v - 50.62) < 0.01));
  assert.ok(energy(planes[0], ref) < 0.002 * energy(x, ref));
});

test('a missing fundamental still tracks at CD and video sample rates', () => {
  for (const rate of [44100, 48000, 96000]) {
    const ref = Float32Array.from({ length: rate * 3 }, (_, i) => 0.13 * Math.sin((tau * 510.53 * i) / rate));
    const x = ref.map((v, i) => {
      const p = (tau * 60.615 * i) / rate;
      return v + 0.04 * Math.cos(2 * p) + 0.015 * Math.sin(6 * p + 1.3);
    });
    const { planes } = dehum([x], rate, { ...toolsFor(rate).dehum, hz: 60, harmonics: 6 }, noop);
    assert.ok(energy(planes[0], ref) < 0.002 * energy(x, ref));
  }
});

test('the oscillator stops at a silent cut and fits the next take independently', () => {
  const rate = 16000;
  const x = Float32Array.from({ length: rate * 4 }, (_, i) => {
    const t = i / rate;
    return t < 1.5 ? 0.1 * Math.sin(tau * 50.48 * t) : t < 2.25 ? 0 : 0.07 * Math.cos(tau * 49.32 * t);
  });
  const ref = new Float32Array(x.length);
  const { planes } = dehum([x], rate, toolsFor(rate).dehum, noop);
  assert.ok(planes[0].subarray(rate * 1.5, rate * 2.25).every((v) => v === 0));
  assert.ok(energy(planes[0], ref) < 0.002 * energy(x, ref));
});

test('a single impulse has no persistent harmonic evidence even in a short take', () => {
  const rate = 44100;
  const x = new Float32Array(rate / 2);
  x[10000] = 0.9;
  const { planes } = dehum([x], rate, toolsFor(rate).dehum, noop);
  assert.deepEqual(planes[0], x);
});
