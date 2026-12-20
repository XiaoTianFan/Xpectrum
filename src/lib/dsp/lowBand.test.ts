import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fft, inverseFft } from '../fft';
import { lowTransform } from '../processors/lowBand';
import { dewind, defaultDewind } from '../processors/dewind';

test('Low-band analysis and masked synthesis match a full complex transform through padded edges', () => {
  for (const size of [128, 256]) {
    const hop = size / 8;
    const signal = Float32Array.from(
      { length: 5 * size + 3 },
      (_, j) => 0.03 + 0.15 * (-1) ** j + 0.37 * Math.sin(0.024 * j) + 0.13 * Math.cos(j * j * 0.924),
    );
    const window = Float64Array.from({ length: size }, (_, j) => 0.5 - 0.5 * Math.cos((2 * Math.PI * j) / size));
    const transform = lowTransform(signal, size, hop);
    const expected = new Float32Array(signal.length);
    for (let center = 0; center < signal.length; center += hop) {
      const start = center - size / 2;
      const re = window.map((w, j) => w * (signal[start + j] ?? 0));
      const im = new Float64Array(size);
      const mean = re.reduce((s, x) => s + x * x, 0) / ((size * 3) / 8);
      fft(re, im);
      const power = transform.read(center);
      assert.ok(Math.abs(power.reduce((s, v) => s + v, 0) - mean) < 1e-12);
      for (let k = 0; k <= size / 2; k++) {
        assert.ok(Math.abs(re[k] - transform.r[k]) < 1e-11);
        assert.ok(Math.abs(im[k] - transform.i[k]) < 1e-11);
      }
      const mask = Float64Array.from(
        { length: center % (3 * hop) ? size / 8 : size / 2 + 1 },
        (_, k) => 0.45 + 0.4 * Math.sin(k * 1.7 + center),
      );
      for (let k = 0; k < size; k++) {
        const m = mask[Math.min(k, size - k)] ?? 0;
        re[k] *= m;
        im[k] *= m;
      }
      inverseFft(re, im);
      transform.add(center, mask);
      for (let j = Math.max(-start, 0); j < Math.min(signal.length - start, size); j++)
        expected[start + j] += re[j] * window[j] * ((8 * hop) / (3 * size));
    }
    assert.ok(expected.every((x, j) => Math.abs(x - transform.residual[j]) < 1e-7));
  }
});

test('De-wind preserves a moving bass note through both file edges and separates overlapping gusts', () => {
  for (const rate of [8000, 11025, 44100, 48000, 192000]) {
    const tau = 2 * Math.PI;
    const dry = Float32Array.from({ length: rate * 2 }, (_, j) => {
      const t = j / rate;
      const phase = tau * (51 * t + 2.35 * t * t + 0.08 * Math.sin(tau * 3 * t));
      const amp = 0.16 * (1 - 0.39 * Math.sin(tau * t * 2.2));
      return (
        amp * (Math.sin(phase) + 0.48 * Math.cos(2 * phase) + 0.2 * Math.sin(3 * phase + 0.2)) +
        0.01 * Math.sin(3500 * tau * t)
      );
    });
    const wet = dry.map((v, j) => {
      const t = j / rate;
      let wind = 0;
      for (let k = 1; k < 20; k++) {
        const frequency = 4.84 * k + ((0.21 * k * k) % 1.3);
        wind += Math.cos(t * tau * frequency + Math.sin(k * 47) * 3) / Math.sqrt(1 + (k / 7) ** 4);
      }
      return v + ((0.15 * wind) / 3.4) * Math.sin(Math.PI * t) ** 4;
    });
    const error = (x: Float32Array) => x.reduce((s, v, j) => s + (dry[j] - v) ** 2, 0);
    const before = error(wet);
    for (const frequency of [280, 700]) {
      const clean = dry.slice(),
        noisy = wet.slice();
      for (const x of [clean, noisy]) dewind([x], rate, { ...defaultDewind, frequency }, () => {});
      assert.ok(error(clean) < 1e-10, 'modified the clean signal at ' + rate + ' Hz with cutoff ' + frequency);
      assert.ok(error(noisy) < 0.37 * before, 'missed wind at ' + rate + ' Hz with cutoff ' + frequency);
    }
  }
});
