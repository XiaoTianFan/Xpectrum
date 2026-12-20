import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { portableConvolution, simdConvolution } from '../processors/convolution';
import { coefficients, defaultEQ, equalize, magnitude, type EQ } from '../processors/eq';

const wasm = await readFile(new URL('./convolution.wasm', import.meta.url));
const plan = simdConvolution((await WebAssembly.instantiate(wasm)).instance);
const rate = 48000;

test('the double-precision FFT filters two independent channels for both impulse symmetries', () => {
  for (const odd of [false, true])
    for (const n of [4, 8, 256, 4096, 65536]) {
      const taps = new Float64Array(n);
      taps[1] = 0.25;
      taps[n - 1] = odd ? -0.25 : 0.25;
      const a = plan(taps, odd),
        b = portableConvolution(taps, odd);
      for (const f of [a, b]) {
        for (let j = 0; j < n; j++) {
          f.re[j] = Math.cos(0.37 * j);
          f.im[j] = Math.sin(1.7 * j);
        }
        f.run();
      }
      assert.ok(a.re.every((v, j) => Math.abs(v - b.re[j]) < 1e-10));
      assert.ok(a.im.every((v, j) => Math.abs(v - b.im[j]) < 1e-10));
    }
});

test('narrow bass boosts and off-grid notches follow the requested linear-phase response without interchannel leakage', () => {
  const center = 5 * rate + 7;
  for (const [hz, gain] of [
    [20, 18],
    [35, -18],
    [60, 0],
  ]) {
    const eq: EQ = {
      kind: 'eq',
      phase: 'linear',
      amount: 100,
      bands: [{ type: gain ? 'bell' : 'notch', hz, gain, q: 16, enabled: true }],
    };
    const x = new Float32Array(2 * center + 1),
      z = x.slice();
    x[center] = 1;
    equalize([x, z], rate, eq, plan);
    const filters = coefficients(eq, rate);
    for (const f of [0, hz, hz * 1.02, 1000]) {
      let actual = x[center];
      for (let i = 1; i <= center; i++)
        actual += (x[center - i] + x[center + i]) * Math.cos((2 * Math.PI * f * i) / rate);
      const target = magnitude(filters, f, rate);
      assert.ok(
        Math.abs(actual - target) < (f === hz ? 1e-5 : target * 0.002 + 1e-5),
        [hz, f, actual, target].join(' '),
      );
    }
    assert.ok(z.every((v) => Math.abs(v) < 1e-12));
    assert.ok(x.every((v, j) => Math.abs(v - x[x.length - 1 - j]) < 1e-7));
  }
});

test('dual-rate EQ preserves file edges, partial blocks and short clips on the portable path', () => {
  const eq: EQ = {
    kind: 'eq',
    phase: 'linear',
    amount: 87,
    bands: [{ type: 'bell', hz: 42, gain: 12, q: 16, enabled: true }],
  };
  for (const n of [1, 179, 32768, 65551]) {
    const x = Float32Array.from({ length: n }, (_, j) => 0.06 * Math.sin(0.0053 * j) + 0.3 * Math.cos(0.23 * j));
    const a = x.slice(),
      b = x.slice();
    equalize([a], rate, eq, plan);
    equalize([b], rate, eq);
    assert.ok(a.every((v, i) => Math.abs(v - b[i]) < 1e-6));
  }
});

test('rapid treble changes retain the live bass filter state and respect the newest command', async () => {
  const script = await readFile(new URL('../../../public/xpectrum-audio-worklet.js', import.meta.url), 'utf8');
  const port = { onmessage: null, postMessage() {} };
  let player;
  runInNewContext(script, {
    sampleRate: rate,
    AudioWorkletProcessor: class {
      port = port;
    },
    registerProcessor: (_, ctor) => {
      player = new ctor();
    },
  });
  const input = Float32Array.from({ length: rate }, (_, i) => 0.05 * Math.sin((2 * Math.PI * 65 * i) / rate));
  const eq: EQ = { ...defaultEQ(rate), bands: [{ type: 'bell', hz: 65, gain: 15, q: 10, enabled: true }] };
  const original = coefficients(eq, rate);
  const expected = input.slice();
  equalize([expected], rate, eq);
  const send = (data) => port.onmessage({ data });
  send({ type: 'load', channels: [input], length: input.length });
  send({ type: 'play', eq: original, session: 1 });
  let error = 0;
  const out = [new Float32Array(128), new Float32Array(128)];
  for (let j = 0; j < 300; j++) {
    if (j >= 120 && j < 280) {
      const treble = { type: 'highShelf' as const, hz: 10000, gain: j % 3 ? 1 : -1, q: 0.71, enabled: true };
      send({ type: 'eq', session: 1, eq: coefficients({ ...eq, bands: [...eq.bands, treble] }, rate) });
    }
    if (j === 280) send({ type: 'eq', session: 1, eq: original });
    player.process([], [out]);
    for (let i = 0; i < 128; i++) error = Math.max(error, Math.abs(out[0][i] - expected[128 * j + i]));
  }
  assert.ok(error < 0.001, 'max error ' + error);
  assert.deepEqual(out[0], expected.slice(299 * 128, 300 * 128));
});
