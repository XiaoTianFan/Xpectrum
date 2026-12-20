import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fft, inverseFft } from '../fft';
import { lowTransform } from '../processors/lowBand';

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
