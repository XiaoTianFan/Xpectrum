import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { IntegratedGate } from '../metering/loudness';
import { simdDetector, inspect } from '../processors/trueCeiling';
import { reachTarget } from '../processors/target';
import { Measurements } from '../processors/measurements';

import { PcmAudio, PAGE_SIZE } from './pcm';
import { gateDetector, gateTrace, applyGate, defaultGate } from '../processors/gate';
import { trimGate } from '../processors/dynamics';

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

test('a stereo gate opens on the first crossing and cuts at the same samples as the paged overlay', async () => {
  for (const rate of [44100, 48000, 96000]) {
    const first = PAGE_SIZE - 3,
      end = PAGE_SIZE + 1017,
      length = end + rate;
    const x = new Float32Array(length).fill(0.001),
      y = x.slice();
    y.fill(0.6, first, end);
    const opt = { ...defaultGate, trim: true, attack: 7, release: 13, hold: 5, minGap: 1 };
    const a = first - Math.round(0.007 * rate),
      b = end + Math.round(0.013 * rate) + Math.round(0.005 * rate);
    const source = PcmAudio.fromChannels([x, y], rate);
    const view = gateTrace(await gateDetector(source, new AbortController().signal), opt);
    const rendered = applyGate([x, y], rate, opt);
    assert.deepEqual(view, rendered);
    assert.deepEqual(view.cuts, [
      { start: 0, end: a },
      { start: b, end: length },
    ]);
    assert.equal(y[first], Math.fround(0.6));
    assert.equal(x[a], 0);
    assert.ok(x[b - 1] < 1e-6);
    const cut = trimGate([x, y], rate, rendered, opt);
    assert.equal(cut.planes[0].length, b - a);
    assert.equal(cut.planes[1][first - a], Math.fround(0.6));
  }
});
test('instant gate edges do not leak a partial bin before or after a hit', () => {
  const x = new Float32Array(1703).fill(0.001);
  x.fill(0.5, 479, 1206);
  applyGate([x], 48000, { ...defaultGate, attack: 0, release: 0, hold: 0, mute: true });
  assert.ok(x.every((v, i) => v === (i >= 479 && i < 1206 ? 0.5 : 0)));
});

test('linked Loudness rides repeated peaks smoothly and avoids extra drive between hits', () => {
  for (const [hz, period] of [
    [997, 0.6],
    [125, 0.095],
  ]) {
    const rate = 48000;
    const x = Float32Array.from(
      { length: 3 * rate },
      (_, i) => 0.11 * Math.cos((2 * Math.PI * hz * i) / rate) + 0.013 * Math.sin((2 * Math.PI * 151 * i) / rate),
    );
    for (let i = rate / 4; i < x.length; i += Math.round(period * rate)) x[i] += 0.68;
    // A low constant in the other channel lets us observe the linked
    // envelope without dividing by the music at its zero crossings.
    const guide = new Float32Array(x.length).fill(2 ** -18);
    const report = reachTarget([x, guide], rate, { kind: 'loudness', lufs: -14, ceiling: -1 }, undefined, detector);
    assert.ok(Math.abs(report.after.lufs + 14) < 0.02);
    assert.ok(peak(x) <= -1 && report.reduction > 6);
    assert.ok(report.change - (-14 - report.before.lufs) < (hz === 997 ? 0.45 : 1.25));
    let last = 0;
    for (let i = 24; i < guide.length; i += 24) {
      const delta = 20 * Math.log10(guide[i] / guide[i - 24]);
      assert.ok(Math.abs(delta) < 0.6 && Math.abs(delta - last) < 0.15);
      last = delta;
    }
  }
});

test('Loudness reuses input measurements without leaking a previous target or source into the output', () => {
  const rate = 44100;
  const memo = new Measurements();
  for (const revision of [1, 2]) {
    const x = Float32Array.from(
      { length: rate + 113 },
      (_, i) => 0.13 * Math.sin((i * revision) / 70) + (i % 10127 < 26 ? Math.cos(i * 2.23) : 0),
    );
    const dry = [x, x.map((v, i) => -v * 0.53 + 0.081 * Math.sin(0.36 * i))];
    const cache = memo.forSource(revision, 'loudness');
    for (const [lufs, ceiling] of [
      [-14, -1],
      [-8, -2],
      [-18, -1],
      [-14, -1],
      [-10, -3],
    ]) {
      const a = dry.map((z) => z.slice()),
        b = dry.map((z) => z.slice());
      const opt = { kind: 'loudness' as const, lufs, ceiling };
      let runs = 0;
      const counted = {
        ...detector,
        measure(n: number) {
          runs++;
          return detector.measure(n);
        },
      };
      const fresh = reachTarget(a, rate, opt, undefined, counted);
      const coldRuns = runs;
      runs = 0;
      const result = reachTarget(b, rate, opt, undefined, counted, cache);
      assert.deepEqual(result, fresh);
      assert.deepEqual(b, a);
      if (lufs === -18) {
        // Even a cache hit must verify the final samples.
        assert.ok(runs > 0 && runs < coldRuns);
      }
    }
  }
});
