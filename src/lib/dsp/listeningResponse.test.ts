import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { simdConvolution, portableConvolution } from '../processors/convolution';
import { through, interpolate, flatResponse, minimumPhase, convolve } from '../listening/response';
import { headphones, stops } from '../listening/headphones';
import { fft } from '../fft';

const plan = simdConvolution(
  new WebAssembly.Instance(new WebAssembly.Module(readFileSync(new URL('./convolution.wasm', import.meta.url)))),
);
test('all headphone curves are smooth, measured in the correct direction and give identity through the same pair', () => {
  assert.equal(headphones.length, 36);
  assert.equal(new Set(headphones.map((p) => p.name)).size, headphones.length);
  for (const { db } of headphones) {
    assert.equal(db.length, stops.length);
    const f = interpolate(stops, db),
      identity = through(f, f, 1, 6);
    for (let j = 0; j < stops.length - 1; j++) {
      for (let k = 0; k <= 10; k++) {
        const x = stops[j] + ((stops[j + 1] - stops[j]) * k) / 10;
        assert.ok(f(x) <= Math.max(db[j], db[j + 1]) + 1e-6 && f(x) >= Math.min(db[j], db[j + 1]) - 1e-6);
        assert.equal(identity(x), 0);
      }
    }
  }
  const wired = interpolate(stops, headphones[0].db);
  assert.ok(wired(25) < -15);
  assert.ok(through(wired, flatResponse, 1, 6)(20) <= 6);
  assert.equal(through(flatResponse, wired, 1, 6)(20), wired(20));
});

test('minimum-phase magnitude follows the requested transfer through both the bass and treble', () => {
  for (const rate of [8000, 44100, 48000, 96000, 192000]) {
    for (const idx of [0, 6, 16]) {
      const f = interpolate(stops, headphones[idx].db);
      const ir = minimumPhase(rate, f);
      assert.ok(Math.abs(ir[0]) > 0.4);
      assert.ok(ir.subarray(ir.length / 4).every((y) => y === 0));
      const real = ir,
        imag = new Float64Array(real.length);
      fft(real, imag);
      let worst = 0;
      for (let k = 0; k <= real.length / 2; k++) {
        const hz = (k * rate) / real.length;
        worst = Math.max(worst, Math.abs(20 * Math.log10(Math.hypot(real[k], imag[k])) - f(hz)));
      }
      assert.ok(worst < 0.28, 'rate ' + rate + ' profile ' + idx + ' missed by ' + worst + ' dB');
    }
  }
});
test('packed mono and stereo convolution handles partial blocks, overlap tails and polarity', () => {
  for (const engine of [plan, portableConvolution])
    for (const count of [1, 2])
      for (const n of [1, 15, 49, 97, 321, 960]) {
        const x = Float32Array.from({ length: n }, (_, j) => Math.sin(43.9 * j * j));
        const y = x.map((v, j) => 0.1 * v + Math.sin(j * 0.743));
        const input = [x, y].slice(0, count),
          output = input.map((o) => o.slice());
        const taps = Float64Array.from({ length: 64 }, (_, j) => (j >= 16 ? 0 : Math.cos(123 * j) / 10));
        convolve(output, taps.slice(), engine);
        for (const [c, z] of output.entries()) {
          for (let j = 0; j < n; j++) {
            let expected = 0;
            for (let k = 0; k < 16 && k <= j; k++) expected += taps[k] * input[c][j - k];
            assert.ok(Math.abs(expected - z[j]) < 1e-6);
          }
        }
      }
});
