import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { IntegratedGate } from '../metering/loudness';
import { simdDetector, inspect } from '../processors/trueCeiling';
import { reachTarget } from '../processors/target';

const wasm = await readFile(new URL('./ceiling.wasm', import.meta.url));
const detector = simdDetector((await WebAssembly.instantiate(wasm)).instance);
const peak = (x: Float32Array) => 20 * Math.log10(inspect(x, detector, new Float32Array(Math.ceil(x.length / 16))));

test('offline loudness uses exact linear energies on either side of the relative gate', () => {
  // Set the mean to precisely ten times the gate. Quantizing the gate to
  // a hundredth of a LU would include both of these very different cases.
  const gate = 10 ** ((-30.002 + 0.691) / 10);
  for (const first of [0.99995, 1.00005]) {
    const meter = new IntegratedGate();
    meter.add(gate * first);
    meter.add(gate * (20 - first));
    meter.add(1e-12);
    const expected = -30.002 + 10 * Math.log10(first > 1 ? 10 : 20 - first);
    assert.ok(Math.abs(meter.integrated - expected) < 1e-9);
  }
});

test('Loudness guards intersample bursts locally, including partial bins, with one stereo envelope', () => {
  for (const rate of [44100, 48000, 96000]) {
    const n = rate + 13;
    const hit = 22222;
    const x = Float32Array.from(
      { length: n },
      (_, i) =>
        0.1 * Math.cos((2 * Math.PI * 441 * i) / rate) +
        (Math.abs(i - hit) < 10 || i > n - 6 ? 0.8 * Math.sin(2 * Math.PI * 0.4375 * i + 0.1) : 0),
    );
    const y = x.map((v) => -v / 2);
    const original = x.slice();
    const report = reachTarget([x, y], rate, { kind: 'loudness', lufs: -14, ceiling: -1 }, undefined, detector);
    const measured = peak(x);
    assert.ok(measured <= -1);
    assert.ok(Math.abs(measured - report.after.peak) < 0.0001);
    assert.ok(Math.abs(report.after.lufs + 14) < 0.05);
    assert.ok(x.every((v, i) => -v / 2 === y[i]));
    assert.ok(Math.abs(x[50] / original[50] - 10 ** (report.change / 20)) < 1e-5);
  }
});

test('Loudness prioritizes the ceiling on a continuous signal with an impossible LUFS request', () => {
  const x = Float32Array.from(
    { length: 32000 },
    (_, i) => 0.1 * Math.cos((2 * Math.PI * 441 * i) / 48000) + 0.8 * Math.sin((2 * Math.PI * 21000 * i) / 48000 + 0.1),
  );
  const report = reachTarget([x], 48000, { kind: 'loudness', lufs: -9, ceiling: -12 }, undefined, detector);
  assert.ok(peak(x) <= -12 && report.after.lufs < -10);
});
