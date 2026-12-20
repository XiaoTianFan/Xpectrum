import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { wasmKernel, HOP_SIZE as H, BLOCK } from './kernel';
import { PAGE_SIZE, PcmAudio } from './pcm';
import { cachedLevels, sampleLevels } from './sampleLevels';
import { selectionSpans } from './playbackLoop';
import { processAudioToSpectrogram, refreshRegions } from '../audioEngine';
import { fade } from '../processors/dynamics';
import { repair, repairChannels, type Region } from '../processors/repair';
import { toolsFor } from '../processors/model';
import { fadeSpans, installEdit, localEdit, localSpans } from '../processors/localEdit';
import { copyForWorker } from '../processors/transfer';
import type { SelectionArea } from '../../store';

const wasm = await readFile(new URL('./kernel.wasm', import.meta.url));
const fft = wasmKernel((await WebAssembly.instantiate(wasm)).instance);
const rate = 44100,
  n = 5 * BLOCK * H + 3129;
const options = toolsFor(rate);
const signal = new AbortController().signal;
const fixture = () =>
  Float32Array.from(
    { length: n },
    (_, i) => 0.45 * Math.sin(0.043 * i + 0.35 * Math.cos(0.006 * i)) + 0.07 * Math.cos(i * 0.0251),
  );
const range = (a: number, b: number, extras: Partial<SelectionArea> = {}): SelectionArea => ({
  id: String(a),
  type: 'time',
  startX: a / n,
  endX: b / n,
  startY: 0,
  endY: 1,
  ...extras,
});
const band = (a: number, b: number) => range(a, b, { type: 'rectangle', startY: 0.34, endY: 0.46 });
function exact(actual: Float32Array, expected: Float32Array) {
  assert.equal(actual.length, expected.length);
  const i = actual.findIndex((v, i) => !Object.is(v, expected[i]));
  assert.equal(i, -1, 'first sample difference at ' + i + ' (' + actual[i] + ' vs ' + expected[i] + ')');
}

test('sparse time repair is identical to a whole recording pass at edges, between gaps and under inversion', async () => {
  const x = fixture();
  const seed = [range(0, 47), range(70016, 70018), range(70233, 70882), range(340000, 346896), range(n - 1002, n)];
  for (const { startX, endX } of seed) x.fill(0.91, Math.round(startX * n), Math.round(endX * n));
  const inverted = [range(47, 70016), range(70018, 70233), range(70882, 340000), range(346896, n - 1002)];
  const source = PcmAudio.fromChannels([x], rate);
  let previous: Float32Array;
  for (const region of [
    { selections: seed, inverted: false },
    { selections: inverted, inverted: true },
  ]) {
    const plan = localEdit('repair', region, n, rate);
    assert.ok(plan && plan.size < n * 0.1);
    const [samples] = await copyForWorker(source, signal, plan);
    const solve = (y: Float32Array) =>
      repair(y, rate, options.repair, region, () => {}, fft, y === samples ? plan : undefined);
    const result = installEdit(source, plan, [solve(samples)]);
    const expected = solve(x);
    exact(result.read(0), expected);
    if (previous) exact(previous, expected);
    previous = expected;
    assert.equal(result.planes[0][2], source.planes[0][2]);
  }
});

test('sparse band repair keeps the absolute frame grid and synthesis tails through the last partial hop', async () => {
  const x = fixture();
  const source = PcmAudio.fromChannels([x], rate);
  for (const selection of [band(0, 2600), band(159827, 179384), band(n - 3415, n)]) {
    const region: Region = { selections: [selection], inverted: false };
    const plan = localEdit('repair', region, n, rate);
    assert.ok(plan);
    const [samples] = await copyForWorker(source, signal, plan);
    for (const direction of ['time', 'frequency', 'both'] as const) {
      const opts = { ...options.repair, direction, strength: 64 };
      const patch = repair(samples, rate, opts, region, () => {}, fft, plan);
      const expected = repair(x, rate, opts, region, () => {}, fft);
      exact(installEdit(source, plan, [patch]).read(0), expected);
      for (const { start, end } of plan.output)
        assert.ok(expected.subarray(start, end).some((v, j) => v !== x[start + j]));
    }
    assert.equal(localEdit('repair', { ...region, inverted: true }, n, rate), undefined);
  }
});

test('inverted fades work on the complement of the selected time ranges', () => {
  const region = { selections: [range(27, 840), band(873, n)], inverted: true };
  const ranges = [
    { start: 0, end: 27 },
    { start: 840, end: 873 },
  ];
  assert.deepEqual(fadeSpans(region, n), ranges);
  const plan = localEdit('fade', region, n, rate);
  assert.deepEqual(
    plan.output.map(({ start, end }) => ({ start, end })),
    ranges,
  );
  assert.deepEqual(fadeSpans({ selections: [range(0, n)], inverted: true }, n), []);
  assert.deepEqual(fadeSpans({ selections: [], inverted: false }, n), [{ start: 0, end: n }]);
});

test('stereo fade across page and tile boundaries refreshes only affected tiles and counts all clipped samples', async () => {
  const left = fixture(),
    right = fixture();
  left[0] = 1.8;
  right[PAGE_SIZE * 10 + 8] = -1.1;
  left[n - 1] = 2.4;
  const source = PcmAudio.fromChannels([left, right], rate);
  const settings = { ...options.fade, curve: 'smooth' as const, direction: 'in' as const, bend: 87 };
  const selections = [range(0, 728), range(BLOCK * H - 688, BLOCK * H + 4), range(n - 4257, n)];
  const plan = localEdit('fade', { selections, inverted: false }, n, rate);
  assert.ok(plan && plan.size < n * 0.01);
  const before = await sampleLevels(source, signal);
  assert.equal(before.count, 3);
  assert.equal(before.peak, left[n - 1]);
  const input = await copyForWorker(source, signal, plan);
  fade(input, localSpans(plan), settings);
  const target = installEdit(source, plan, input);
  assert.equal(cachedLevels(target), undefined);
  const expected = [left.slice(), right.slice()];
  fade(expected, selectionSpans(selections, n), settings);
  for (const [c, ref] of expected.entries()) exact(target.read(c), ref);
  const levels = await sampleLevels(target, signal);
  assert.equal(levels.count, 2);
  assert.equal(levels.peak, left[n - 1]);
  assert.equal(cachedLevels(source), before);
  assert.equal(cachedLevels(target), levels);
  const first = { sourceFileName: null, ...(await processAudioToSpectrogram(source)) };
  const { spectrogram } = await refreshRegions(first, target, plan.output);
  const full = await processAudioToSpectrogram(target);
  assert.equal(spectrogram.tiles[2], first.spectrogram.tiles[2]);
  assert.notEqual(spectrogram.tiles[0], first.spectrogram.tiles[0]);
  assert.equal(spectrogram.peakPower, full.spectrogram.peakPower);
  for (const [i, tile] of spectrogram.tiles.entries()) {
    const fresh = full.spectrogram.tiles[i];
    exact(tile.peaks, fresh.peaks);
    assert.equal(
      tile.levels.findIndex((v, j) => v !== fresh.levels[j]),
      -1,
    );
  }
  assert.equal(localEdit('fade', { selections: [range(0, n * 0.7)], inverted: false }, n, rate), undefined);
});

test('sparse stereo repair keeps the channel balance, region edges and partial strength across adjacent gaps', async () => {
  const x = fixture();
  const y = x.map((v, i) => v * 0.7 + 0.0001 * Math.cos(i * 0.041));
  const seed = [
    [48000, 48104],
    [51400, 52270],
    [191810, 192356],
    [298455, 301831],
    [501123, 509714],
  ];
  const region = { selections: seed.map(([a, b]) => range(a, b)), inverted: false };
  for (const [a, b] of seed) {
    x.fill(0.9, a, b);
    y.fill(-0.54, a, b);
  }
  const data = [x, y];
  const source = PcmAudio.fromChannels(data, rate);
  const plan = localEdit('repair', region, n, rate);
  assert.ok(plan);
  const work = await copyForWorker(source, signal, plan);
  const opt = { ...options.repair, strength: 43 };
  const full = repairChannels(data, rate, options.repair, region, () => {}, fft);
  const partial = repairChannels(data, rate, opt, region, () => {}, fft);
  const compact = repairChannels(work, rate, opt, region, () => {}, fft, plan);
  const actual = installEdit(source, plan, compact);
  for (const c of [0, 1]) {
    exact(actual.read(c), partial[c]);
    const expected = data[c].slice();
    for (const [a, b] of seed) {
      for (let j = a; j < b; j++) expected[j] += ((full[c][j] - expected[j]) * 43) / 100;
    }
    exact(expected, partial[c]);
  }
});
