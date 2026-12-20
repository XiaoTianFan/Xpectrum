import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PcmAudio, PAGE_SIZE } from './pcm';
import { trackChanges, installChanges, type Mark } from '../processors/changes';
import { deess, declip } from '../processors/dynamics';
import { dewind } from '../processors/dewind';
import { deplosive } from '../processors/deplosive';
import { declick } from '../processors/restore';
import { applyGate } from '../processors/gate';
import { toolsFor } from '../processors/model';

const rate = 44100,
  n = 8 * rate + 16721;
const d = toolsFor(rate);
const noop = () => {};

test('write ranges include single samples, exclusive boundaries and the partial final page', () => {
  const x = new Float32Array(n).fill(0.5);
  const source = PcmAudio.fromChannels([x], rate);
  const y = x.slice();
  const changes = trackChanges(n);
  const empty = changes.pack([y]);
  assert.deepEqual(empty.spans, []);
  for (const [a, b] of [
    [0, 1],
    [1022, 1026],
    [PAGE_SIZE * 7 - 1, PAGE_SIZE * 7 + 1],
    [n - 3, n],
  ]) {
    y.fill(1.25, a, b);
    changes.mark(a, b);
  }
  const packed = changes.pack([y]);
  assert.equal(packed.spans.length, 3);
  const result = installChanges(source, packed.spans, packed.planes);
  assert.deepEqual(result.read(0), y);
  assert.equal(result.planes[0][2], source.planes[0][2]);
  assert.equal(source.read(0, 1022, 1)[0], 0.5);
  changes.mark(0, n);
  const dense = changes.pack([y]);
  assert.equal(dense.spans, undefined);
  assert.equal(dense.planes[0], y);
});

function localized(
  name: string,
  disturb: (t: number, i: number, x: number) => number,
  process: (samples: Float32Array[], mark: Mark) => void,
) {
  test(name + ' change ranges preserve both channels and every quiet tail', () => {
    const dry = Float32Array.from({ length: n }, (_, i) => 0.042 * Math.sin((639 * i) / rate));
    const original = [dry, dry.map((v, i) => disturb(i / rate - 2.36, i, v))];
    const audio = PcmAudio.fromChannels(original, rate);
    const output = original.map((x) => x.slice());
    const changes = trackChanges(n);
    process(output, changes.mark);
    const packed = changes.pack(output);
    assert.ok(packed.spans?.length);
    assert.ok(packed.planes[0].length < n / 4);
    assert.ok(output[1].some((v, i) => v !== original[1][i]));
    const result = installChanges(audio, packed.spans, packed.planes);
    for (let c = 0; c < 2; c++) {
      const actual = result.read(c);
      const first = actual.findIndex((v, i) => !Object.is(v, output[c][i]));
      assert.equal(first, -1, 'changed sample omitted at ' + first);
    }
  });
}
localized(
  'De-wind',
  (t, i, x) => x + (t > 0 && t < 0.118 ? 0.52 * Math.sin((311 * i) / rate) : 0),
  (y, mark) => dewind(y, rate, d.dewind, noop, mark),
);
localized(
  'De-plosive',
  (t, i, x) => x + 0.68 * Math.exp(-((t / 0.031) ** 2)) * Math.sin((374 * i) / rate),
  (y, mark) => deplosive(y, rate, d.deplosive, noop, mark),
);
localized(
  'De-ess',
  (t, i, x) => x + (t > 0 && t < 0.087 ? 0.24 * Math.sin((2 * Math.PI * 6100 * i) / rate) : 0),
  (y, mark) => deess(y, rate, { ...d.deess, frequency: 6100, release: 22 }, mark),
);
localized(
  'Noise gate',
  (t, i, x) => (t > 0 && t < 0.423 ? x * 0.019 : x),
  (y, mark) => applyGate(y, rate, d.gate, mark),
);
localized(
  'De-clip',
  (t, i, x) => Math.max(-0.98, Math.min(0.98, x + 1.64 * Math.exp(-((t / 0.012) ** 2)) * Math.sin((1315 * i) / rate))),
  (y, mark) => declip(y, rate, d.declip, noop, mark),
);
localized(
  'De-click',
  (t, i, x) => x + (i === 1024 || i === n - 81 ? 1 : 0) + (t > 1 && t <= 1.00035 ? 0.71 : 0),
  (y, mark) => {
    y[1] = declick(y[1], rate, d.declick, mark).samples;
  },
);

test('difference monitoring shares silence and keeps polarity and floating peaks from the applied signal', async () => {
  const { differenceAudio } = await import('../processors/difference');
  const source = PcmAudio.fromChannels([new Float32Array(n).fill(0.42), new Float32Array(n).fill(-0.26)], rate);
  const wet = source.withPatches([
    { start: PAGE_SIZE - 1, samples: [Float32Array.of(1.31, 0.4, -0.74), null] },
    { start: n - 3, samples: [null, Float32Array.of(1.2, 0.4, -0.74)] },
  ]);
  const signal = new AbortController().signal;
  for (const restored of [true, false]) {
    const diff = await differenceAudio(source, wet, restored, signal);
    assert.equal(diff.length, n);
    assert.equal(diff.planes[0][3], diff.planes[1][0]);
    assert.equal(diff.planes[0][2], diff.planes[1][2]);
    assert.notEqual(diff.planes[0][1], diff.planes[0][2]);
    for (let c = 0; c < 2; c++) {
      const x = source.read(c),
        y = wet.read(c);
      const z = diff.read(c);
      const first = z.findIndex((v, i) => v !== Math.fround(restored ? y[i] - x[i] : x[i] - y[i]));
      assert.equal(first, -1);
    }
  }
  const stop = new AbortController();
  stop.abort();
  await assert.rejects(differenceAudio(source, wet, true, stop.signal), { name: 'AbortError' });
  await assert.rejects(
    differenceAudio(source, PcmAudio.fromChannels([new Float32Array(4)], rate), false, signal),
    /same length/,
  );
});
