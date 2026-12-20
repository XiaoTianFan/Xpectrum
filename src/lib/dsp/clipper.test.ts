import { mixChannels } from '../processors/mixing';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clip } from '../processors/clipper';
import { declip, image } from '../processors/dynamics';
import { toolsFor } from '../processors/model';

const rate = 48000;
const tools = toolsFor(rate);
const hard = { ...tools.clipper, ceiling: -6, oversample: false };
const ceiling = 10 ** (hard.ceiling / 20);

test('each channel can flip polarity independently, exactly and before the mono sum', () => {
  const a = Float32Array.of(0.7, -0.2, 0.00000001, 1.5);
  const b = Float32Array.of(0.1, -0.5, -1.75, -0.6);
  for (const invertLeft of [false, true])
    for (const invertRight of [false, true]) {
      const opt = { ...tools.mixing, invertLeft, invertRight };
      const [left, right] = mixChannels([a.slice(), b.slice()], rate, opt).planes;
      assert.deepEqual(left, invertLeft ? a.map((v) => -v) : a);
      assert.deepEqual(right, invertRight ? b.map((v) => -v) : b);
      assert.deepEqual(mixChannels([left, right], rate, opt).planes, [a, b]);
    }
  const mixed = mixChannels([a.slice(), a.map((v) => -v)], rate, { ...tools.mixing, invertRight: true });
  const corrected = image(mixed.planes, rate, {
    ...tools.image,
    width: 0,
    advanced: true,
    bands: [{ hz: 0, initialHz: 0, width: 0 }, { hz: 120, initialHz: 120, width: 100 }],
  });
  assert.deepEqual(corrected, [a, a]);
});

test('hard clipping trims both polarities without changing quiet samples or the other channel', () => {
  const x = Float32Array.of(-1.2, -0.5, 0, 0.125, 0.4, 1.3),
    y = x.map((v) => v / 10);
  const unchanged = y.slice();
  const { trace, note } = clip([x, y], rate, hard);
  assert.deepEqual(x, Float32Array.of(-ceiling, -0.5, 0, 0.125, 0.4, ceiling));
  assert.deepEqual(y, unchanged);
  assert.ok(trace.values[0] > 8 && !trace.right.some(Boolean));
  assert.match(note, /-6.00 dBFS/);
});

test('soft knee starts below the ceiling, bends monotonically and stays symmetric', () => {
  const x = Float32Array.from({ length: 2001 }, (_, i) => i / 1000 - 1);
  clip([x], rate, { ...hard, soft: true, knee: 6 });
  assert.equal(x[1250], 0.25);
  assert.ok(x[1500] < 0.5 && x[1500] > 0.4);
  for (let i = 1; i < x.length; i++) {
    assert.ok(x[i] >= x[i - 1] && Math.abs(x[i]) <= ceiling + 1e-7);
    assert.ok(x[i] === -x[2000 - i]);
  }
});

test('16x path avoids seams, preserves clean audio and detects intersample clipping', () => {
  const run = (at: number) => {
    const x = new Float32Array(17000).fill(0.02);
    x[at] = 1;
    const { trace } = clip([x], rate, { ...hard, oversample: true });
    assert.ok(trace.values[Math.floor(at / trace.step)] > 5);
    assert.ok(x.every((v) => Math.abs(v) <= ceiling + 1e-7));
    assert.equal(x[at + 100], Math.fround(0.02));
    return x.slice(at - 65, at + 66);
  };
  for (const i of [8191, 8192, 8193, 16384]) assert.deepEqual(run(i), run(6000));
  const x = Float32Array.from({ length: 5000 }, (_, i) => (i % 4 < 2 ? 0.7 : -0.7));
  const y = x.slice();
  const { trace } = clip([x], rate, tools.clipper);
  assert.ok(trace.values[10] > 0.8 && x[1000] < y[1000]);
  const quiet = y.map((v) => v * 0.3);
  const copy = quiet.slice();
  assert.ok(!clip([quiet], rate, tools.clipper).trace.values.some(Boolean));
  assert.deepEqual(quiet, copy);
});

test('16x clipping reduces the folded third harmonic of a 10 kHz sine', () => {
  function folded(oversample: boolean) {
    const x = Float32Array.from({ length: rate }, (_, i) => 0.97 * Math.sin((2 * Math.PI * 10000 * i) / rate));
    clip([x], rate, { ...hard, oversample });
    return Math.abs(x.reduce((sum, v, i) => sum + Math.sin((2 * Math.PI * 18000 * i) / rate) * v, 0));
  }
  assert.ok(folded(true) < folded(false) * 0.4);
});

test('restoration and clipping mark only the affected channel and time', () => {
  const right = Float32Array.from({ length: 2400 }, (_, i) =>
    i >= 960 && i < 1440 ? Math.min(1, Math.max(-1, 1.2 * Math.sin((2 * Math.PI * 500 * i) / rate))) : 0,
  );
  const planes = [new Float32Array(right.length), right];
  const restored = declip(planes, rate, tools.declip).trace;
  const clipped = clip(planes, rate, hard).trace;
  for (const trace of [restored, clipped]) {
    assert.ok(!trace.values.some(Boolean));
    assert.ok(!trace.right.subarray(0, 20).some(Boolean));
    assert.ok(trace.right.subarray(20, 30).some((v) => v > 0));
    assert.ok(!trace.right.subarray(30).some(Boolean));
  }
});
