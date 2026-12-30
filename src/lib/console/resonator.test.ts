import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newStrip, type Insert, type Strip } from './model';
import { Rack, hasInsert } from './inserts';
import { insertTail, resolveInsert, moveInsert } from './rack';
import { rackOrder } from './rackSchema';
import { modeHz, modeAmplitude } from './resonator';

const rate = 48000;
const fx = (patch: Partial<Insert>) => ({ ...newStrip().fx, ...patch });
const wet = { resonance: 100, tuneHz: 630, dispersion: 100, ringTime: 0.5, absorption: 0, splitCents: 0 };
function process(rack: Rack, data: Float64Array, size: number) {
  const right = new Float64Array(data.length);
  for (let i = 0; i < data.length; i += size) {
    rack.process(data.subarray(i), right.subarray(i), Math.min(size, data.length - i), false, i);
  }
  assert.ok(right.every((v) => v === 0));
  return data;
}
function magnitude(x: Float64Array, hz: number, rate: number) {
  let a = 0,
    b = 0;
  for (let i = 0; i < x.length; i++) {
    const phase = (2 * Math.PI * hz * i) / rate;
    a += x[i] * Math.sin(phase);
    b += x[i] * Math.cos(phase);
  }
  return Math.hypot(a, b);
}
test('legacy sessions keep the original four-slot permutation, new edits include the fifth slot', () => {
  const order = rackOrder.parse(['echo', 'compressor', 'reverb', 'eq']);
  const old = fx({ order });
  const first = moveInsert(old, 'resonator', 0);
  assert.deepEqual(first.order, ['resonator', ...order]);
  assert.deepEqual(resolveInsert(old).order, [...order, 'resonator']);
  assert.equal(old.order.length, 4);
  assert.equal(hasInsert(old), false);
  assert.ok(!rackOrder.safeParse(['echo', 'eq', 'reverb', 'resonator']).success);
  assert.ok(!rackOrder.safeParse([...order, 'echo']).success);
  assert.ok(rackOrder.safeParse(first.order).success);
});
test('the four poles sound at the measured pitches and lose 60 dB over one ring time', () => {
  const x = new Float64Array(rate);
  x[0] = 0.05;
  const rack = new Rack(rate);
  rack.configure(fx(wet), true);
  const result = process(rack, x, 127);
  for (const hz of [630, 1563, 2927, 4640]) {
    const a = magnitude(result.subarray(0, rate / 2), hz, rate);
    const b = magnitude(result.subarray(rate / 2), hz, rate);
    assert.ok(a > 20 * magnitude(result, hz - 70, rate));
    assert.ok(Math.abs(20 * Math.log10(b / a) + 60) < 0.04);
  }
  assert.ok(rack.ringing);
  rack.reset();
  assert.ok(!rack.ringing);
  assert.equal(insertTail({ ...newStrip(), fx: fx(wet) }), 0.7);
});
test('glass to harmonic morph, alternate stereo split, Nyquist and the resonant overload guard', () => {
  const f = resolveInsert(fx({ ...wet, splitCents: 12, dispersion: 0 }));
  assert.equal(modeHz(f, 0, 1), modeHz(f, 0, -1));
  for (let i = 1; i < 4; i++) {
    assert.equal(modeHz(f, i), 630 * (1 + i));
    assert.ok(Math.abs(1200 * Math.log2(modeHz(f, i, 1) / modeHz(f, i, -1)) - (i % 2 ? 12 : -12)) < 1e-9);
  }
  assert.equal(modeAmplitude(f, 2, 3950, 8000), 0);
  const rack = new Rack(8000);
  rack.configure(fx({ ...wet, ringTime: 8, excitation: 18, tuneHz: 2400 }), true);
  const sine = process(
    rack,
    Float64Array.from({ length: 8000 }, (_, i) => Math.sin((2 * Math.PI * 2400 * i) / 8000)),
    128,
  );
  assert.ok(sine.every((v) => Math.abs(v) <= 1));
  assert.ok(magnitude(sine, 2400, 8000) > 3000);
});
test('a fast moving glass response nulls between live and offline quanta including bypass and reset', () => {
  const curves: Strip['curves'] = {};
  for (const [key, values] of Object.entries({
    tuneHz: [64, 2400, 344, 201, 92],
    resonance: [0, 90, 33, 100, 0],
    resonatorOn: [1, 0, 1, 1, 1],
    ringTime: [0.1, 8, 2, 1.45, 0.3],
    dispersion: [100, 40, 0, 61, 100],
    absorption: [10, 54, 24, 93, 66],
    splitCents: [0, 8, 14, 9, 5],
  }))
    curves['fx.' + key] = values.map((value, i) => ({ time: [0, 117, 291, 5871, 9425][i] / rate, value }));
  const rack = new Rack(rate);
  const signal = Float64Array.from({ length: 14000 }, (_, i) => Math.sin(i / 8) * 0.4);
  rack.configure(fx({}), true, curves);
  const expected = process(rack, signal.slice(), 1024);
  assert.ok(expected.some((v, i) => Math.abs(v - signal[i]) > 0.01));
  for (const block of [1, 71, 128, 4096]) {
    rack.reset();
    const rendered = process(rack, signal.slice(), block);
    assert.ok(rendered.every((v, i) => Math.abs(expected[i] - v) < 1e-11));
  }
});
