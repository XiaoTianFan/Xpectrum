import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BINS, WINDOW_SIZE } from './kernel';
import { toolsFor } from '../processors/model';
import { denoise, noiseProfile, dehum } from '../processors/restore';
import { noiseBands, noisePlan, noisePlot, overrideAt, reduction, type NoiseReading } from '../processors/noiseCurve';

const rate = 48000;
const base = toolsFor(rate).denoise;
const noop = () => {};
const near = (actual: number, expected: number, tolerance = 1e-6) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, actual + ' vs ' + expected);
const bin = (hz: number) => Math.round((hz * WINDOW_SIZE) / rate);
const tone = (hz: number, j: number) => Math.sin((2 * Math.PI * hz * j) / rate);

test('the reduction EQ respects Nyquist, interpolates smoothly and leaves neutral settings unchanged', () => {
  for (const sampleRate of [8000, 11025, 16000, 44100, 48000, 96000, 192000]) {
    const bands = noiseBands(sampleRate);
    assert.ok(bands.length > 3 && bands.at(-1) <= sampleRate / 2);
    const eq = bands.map((_, i) => (i % 2 ? -8 : 16));
    for (const [i, hz] of bands.entries()) {
      near(overrideAt(hz, bands[0], eq), eq[i]);
      near(overrideAt(hz * 1.00001, bands[0], eq), eq[i]);
      if (i > 0) near(overrideAt(hz / Math.SQRT2, bands[0], eq), 4);
    }
    near(overrideAt(0, bands[0], eq), 16);
    near(overrideAt(sampleRate, bands[0], eq), eq.at(-1));
  }
  const profile = new Float64Array(BINS + 1).fill(1);
  const input = profile.map((_, i) => i * 0.01);
  const opt = { ...base, threshold: 0, smoothing: 0 };
  const plan = noisePlan(profile, opt, rate);
  for (let k = 0; k <= BINS; k++) near(reduction(k, input, plan), Math.max(10 ** (-opt.depth / 20), 1 - 1 / input[k]));
});

test('the displayed learned level, residual and energy cut agree with measured stereo output', () => {
  const planes = [1, 0.5].map((gain) =>
    Float32Array.from({ length: rate }, (_, j) => gain * (0.05 * tone(1000, j) + 0.035 * tone(8000, j))),
  );
  const power = planes.map((x) => noiseProfile(x, [{ start: 0, end: x.length }]));
  const eq = noiseBands(rate).map((hz) => (hz === 1000 ? -12 : hz === 8000 ? 12 : 0));
  const opt = { ...base, eq, profile: { power, seconds: 1 }, threshold: 9, smoothing: 83 };
  const report: NoiseReading[] = [];
  const output = planes.map((x, i) => denoise(x, opt, noop, i, rate, report));
  const chart = noisePlot(opt, rate, power, report);
  const estimate = noisePlot(opt, rate, power);
  assert.deepEqual(chart.raw, estimate.raw);
  assert.deepEqual(chart.threshold, estimate.threshold);
  for (const hz of [1000, 8000]) {
    const k = bin(hz);
    const expected = hz === 1000 ? 0 : 24;
    near(chart.cut[k], expected, 0.03);
    near(chart.raw[k] - chart.residual[k], expected, 0.03);
    near(chart.residual[k], estimate.residual[k], 0.03);
    for (const [c, y] of output.entries()) {
      const amplitude = (x: Float32Array) => x.subarray(4800, 43200).reduce((s, v, j) => s + v * tone(hz, j), 0);
      near(-20 * Math.log10(amplitude(y) / amplitude(planes[c])), chart.cut[k], 0.04);
    }
  }
});

test('threshold and smoothing feed the preview calculation, with finite levels on silence', () => {
  const p = new Float64Array(BINS + 1);
  p[15] = 1;
  const a = noisePlot({ ...base, smoothing: 0 }, rate, [p]);
  const b = noisePlot({ ...base, smoothing: 75 }, rate, [p]);
  const c = noisePlot({ ...base, smoothing: 75, threshold: base.threshold + 6 }, rate, [p]);
  assert.ok(a.threshold[14] < b.threshold[14]);
  near(c.threshold[15] - b.threshold[15], 6);
  assert.ok(Object.values(a).every((row) => row.every(Number.isFinite)));
  const report: NoiseReading[] = [];
  const y = denoise(new Float32Array(123), base, noop, 0, rate, report);
  const data = noisePlot(base, rate, [report[0].profile], report);
  assert.ok(y.every((v) => v === 0) && data.cut.every((v) => v === 0));
});

test('hum trace matches the tracked fundamental, harmonic and affected channel', () => {
  const left = Float32Array.from({ length: rate * 2 }, (_, i) => 0.2 * tone(50.5, i) + 0.1 * tone(101, i));
  const result = dehum([left, new Float32Array(left.length)], rate, toolsFor(rate).dehum, noop);
  const { removed, frequencies } = result.hum;
  assert.ok(!removed[1].some(Boolean));
  near(frequencies[2], 50.5, 0.1);
  near(removed[0][2 * 5], 0.2 * (1 - 10 ** (-30 / 20)), 0.001);
  near(removed[0][2 * 5 + 1], 0.1 * (1 - 10 ** (-30 / 20)), 0.001);
  assert.ok(removed[0][2 * 5 + 3] < 0.0001);
});

test('automatic noise estimation protects sustained pitched content with and without added hiss', () => {
  const clean = Float32Array.from({ length: rate * 2 }, (_, j) => 0.19 * tone(441, j) + 0.07 * tone(792, j));
  let seed = 123;
  const noisy = clean.map((v) => v + 0.12 * ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32 - 0.5));
  const error = (x: Float32Array) => x.reduce((sum, v, i) => sum + (v - clean[i]) ** 2, 0);
  const y = denoise(noisy, base, noop);
  assert.ok(error(y) < 0.125 * error(noisy));
  assert.ok(error(denoise(clean, base, noop)) < 1e-6 * error(noisy));
});

test('short noise prints use only the marked samples and compensate for padding', () => {
  const ref = new Float32Array(256);
  ref[128] = 0.25;
  const x = new Float32Array(rate).fill(1);
  x.set(ref, 700);
  const selected = noiseProfile(x, [{ start: 700, end: 956 }]);
  assert.deepEqual(selected, noiseProfile(ref, [{ start: 0, end: 256 }]));
  assert.ok(selected[4] > 0.16 && selected[4] < 0.22);
  assert.throws(() => noiseProfile(x, [{ start: 5, end: 5 }]), /select/i);
});

test('high reduction suppresses isolated random openings and preserves empty stereo channels', async () => {
  const { denoiseChannels } = await import('../processors/denoise');
  let seed = 58;
  const rand = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32 - 0.5;
  const x = Float32Array.from({ length: rate * 3 }, () => 0.04 * (rand() + rand() + rand()));
  const print = noiseProfile(x, [{ start: 0, end: rate }]);
  const opt = { ...base, depth: 36, profile: { seconds: 1, power: [print] } };
  const silent = new Float32Array(x.length);
  const [y, empty] = denoiseChannels([x, silent], opt, noop, rate);
  const energy = (a: Float32Array) => a.reduce((sum, v) => sum + v * v, 0);
  assert.ok(10 * Math.log10(energy(x) / energy(y)) > 29);
  assert.deepEqual(silent, empty);
  const [left, right] = denoiseChannels([x, x.map((v) => -v)], base, noop, rate);
  assert.ok(left.every((v, i) => v === -right[i]));
  assert.deepEqual(denoise(x, { ...base, depth: 0 }, noop), x);
});
