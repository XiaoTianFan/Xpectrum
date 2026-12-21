import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Measurements } from '../processors/measurements';
import { defaultMixing, mixChannels } from '../processors/mixing';
import { defaultDeplosive, deplosive } from '../processors/deplosive';
import { defaultDewind, dewind } from '../processors/dewind';
import { deess } from '../processors/dynamics';

const noop = () => {};
function dry(rate: number, seed: number) {
  const noise = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32 - 0.5;
  const length = rate * 2 + 123;
  const boundary = Math.round(rate / 1000) * 64;
  const x = Float32Array.from({ length }, (_, j) => {
    const t = j / rate;
    return (
      0.08 * Math.sin(1170 * t) +
      0.5 * Math.sin(278 * t) * Math.exp(-((t - 0.47) ** 2) * 720) +
      0.3 * Math.sin(2 * Math.PI * Math.min(6500, 0.36 * rate) * t) * Math.sin(18 * t) ** 6 +
      noise() * (j % boundary < 3 ? 0.7 : 0.001)
    );
  });
  return [x, x.map((v, i) => -v * (0.7 + 0.2 * Math.sin(i * 0.00013)) + 0.003 * noise())];
}

function verify(
  source: Float32Array[],
  cache: Measurements,
  compute: (channels: Float32Array[], memo?: Measurements) => unknown,
) {
  const expected = source.map((x) => x.slice()),
    actual = source.map((x) => x.slice());
  const cold = compute(expected),
    hot = compute(actual, cache);
  for (let c = 0; c < source.length; c++)
    assert.equal(
      actual[c].findIndex((v, i) => !Object.is(v, expected[c][i])),
      -1,
    );
  assert.deepEqual(hot, cold);
}

test('one active measurement per channel survives only the same source, settings and tool within the memory budget', () => {
  const memo = new Measurements(32),
    x = new Float32Array(8);
  let calls = 0;
  const compute = (raw: Float32Array, hz: number) => ({ band: raw.slice(), hz, id: ++calls });
  const run = (source: number, tool: string, c: number, hz: number) =>
    memo.forSource(source, tool).read(c, compute, x, hz);
  const a = run(1, 'a', 0, 55);
  assert.equal(run(1, 'a', 0, 55), a);
  assert.notEqual(run(1, 'a', 1, 55), run(1, 'a', 1, 55));
  const b = run(1, 'a', 0, 60);
  assert.notEqual(a, b);
  assert.equal(run(1, 'a', 0, 60), b);
  assert.notEqual(run(1, 'b', 0, 60), b);
  assert.notEqual(run(1, 'a', 0, 60), b);
  assert.notEqual(run(2, 'a', 0, 60), b);
  assert.equal(calls, 7);
  assert.equal(memo.forSource(0, 'a'), undefined);
});

test('warm channel matching and low-band cleanup follow the current recording and detector settings', () => {
  const rate = 44100,
    memo = new Measurements();
  for (const id of [1, 2]) {
    const input = dry(rate, id + 42);
    for (const frequency of [150, 150, 300, 300, 150]) {
      const stress = frequency === 300 ? 40 : 81;
      verify(input, memo.forSource(id, 'plosive'), (x, c) =>
        deplosive(x, rate, { ...defaultDeplosive, frequency, stress }, noop, undefined, c),
      );
    }
    for (const [frequency, reduction] of [
      [180, 8],
      [180, 16],
      [460, 8],
      [460, 30],
    ]) {
      verify(input, memo.forSource(id, 'wind'), (x, c) =>
        dewind(x, rate, { ...defaultDewind, frequency, reduction }, noop, undefined, c),
      );
    }
    for (const side of [-2, 0, 5]) {
      verify(input, memo.forSource(id, 'mix'), (x, c) =>
        mixChannels(x, rate, { ...defaultMixing, match: 'adaptive', side }, c),
      );
    }
  }
});

test('De-ess can reconstruct single 64 ms blocks from both filter states without rounding or seam changes', () => {
  // Enough room for the energy curves and checkpoints but not the filtered signal.
  const memo = new Measurements(90000);
  for (const rate of [8000, 44100, 96000]) {
    const input = dry(rate, 73);
    for (const [frequency, threshold, attack = 0] of [
      [6500, -25],
      [6500, -25, 15.5],
      [6500, -25, 50],
      [6500, -14],
      [6500, -65],
      [2800, -12],
      [2800, -45],
    ]) {
      verify(input, memo.forSource(rate, 'ess'), (x, c) => {
        const marks: number[] = [];
        const trace = deess(
          x,
          rate,
          { kind: 'deess', frequency, threshold, attack, release: 10, reduction: 11 },
          (a, b) => marks.push(a, b),
          c,
        );
        return { trace, marks };
      });
    }
  }
});
