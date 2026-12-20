import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { fadeGain, fade } from '../processors/dynamics';
import { inspect, simdDetector } from '../processors/trueCeiling';
import { normalize, rotate } from '../processors/levelPhase';
import { sourceSpectrum } from '../playbackSpectrum';
import { PcmAudio } from './pcm';
import { processAudioToSpectrogram } from '../audioEngine';
import { buildGrid, findSimilar, shiftedRegion } from '../similarity';
import { hitSelection, resizeSelection } from '../resizeSelection';
import type { SelectionArea } from '../../store';

const rate = 48000;
const noop = () => {};
const approx = (value: number, expected: number, tolerance = 1e-5) =>
  assert.ok(Math.abs(value - expected) <= tolerance, value + ' ≠ ' + expected);
const detector = simdDetector(
  (await WebAssembly.instantiate(await readFile(new URL('./ceiling.wasm', import.meta.url)))).instance,
);
test('bending every nonlinear fade stays monotone, fixes endpoints and agrees with rendered PCM', () => {
  for (const curve of ['smooth', 'power', 'slow', 'linear'] as const) {
    const mid = fadeGain(0.5, curve);
    if (curve === 'linear') assert.equal(fadeGain(0.5, curve, 100), 0.5);
    else assert.ok(fadeGain(0.5, curve, 80) > mid && fadeGain(0.5, curve, -80) < mid);
    for (const bend of [-100, 0, 100]) {
      const p = new Float32Array(107).fill(1);
      fade([p], [{ start: 2, end: 103 }], { kind: 'fade', direction: 'out', curve, bend });
      assert.equal(p[2], 1);
      assert.equal(p[102], 0);
      assert.equal(p[103], 1);
      for (let i = 0; i < 100; i++) {
        approx(p[2 + i], fadeGain(1 - i / 100, curve, bend));
        assert.ok(p[2 + i] >= p[3 + i]);
      }
    }
  }
});
test('peak normalization uses a single gain, resolves intersample overs and leaves silence intact', () => {
  const x = Float32Array.from({ length: 9600 }, (_, i) => 0.25 * Math.cos(Math.PI / 4 + (i * Math.PI) / 2));
  for (const truePeak of [true, false]) {
    const pair = [x.slice(), x.map((v) => -0.5 * v)];
    const result = normalize(pair, { kind: 'normalize', target: -2, truePeak }, detector, noop);
    const max = Math.max(...pair[0]);
    const peak = inspect(pair[0], detector, new Float32Array(600), Infinity);
    approx(20 * Math.log10(truePeak ? peak : max), -2, 0.0001);
    assert.ok(peak > max * 1.3);
    assert.ok(pair[0].every((v, i) => pair[1][i] === -0.5 * v));
    const next = x.slice();
    normalize([next], { kind: 'normalize', target: -2, truePeak }, undefined, noop, result.measured);
    assert.deepEqual(next, pair[0]);
  }
  const zero = new Float32Array(100);
  normalize([zero], { kind: 'normalize', target: 0, truePeak: true }, detector, noop);
  assert.ok(zero.every((v) => v === 0));
});
test('Normalize leaves numerical silence alone and still raises quiet recordings', () => {
  for (const truePeak of [false, true]) {
    const opt = { kind: 'normalize' as const, target: -1, truePeak };
    for (const level of [1e-39, 1e-14, 1e-10]) {
      const dry = Float32Array.from({ length: 2500 }, (_, i) => level * Math.cos(0.1 * i));
      const x = dry.slice();
      const result = normalize([x], opt, detector, noop);
      if (level < 1e-12) {
        assert.match(result.note, /No gain/);
        assert.deepEqual(x, dry);
      } else assert.ok(x[0] > 0.4 && x[0] < 0.9);
      const cached = dry.slice();
      normalize([cached], opt, undefined, noop, result.measured);
      assert.deepEqual(cached, x);
    }
  }
});

test('phase rotates by the requested angle at multiple frequencies without seams or channel bleed', () => {
  for (const hz of [40, 500, 8000, 20000]) {
    const theta = (2 * Math.PI * hz) / rate;
    const x = Float32Array.from({ length: rate }, (_, i) => Math.cos(i * theta));
    const original = x.slice(),
      right = x.slice();
    rotate([x, right], rate, { kind: 'phase', auto: false, linked: false, angles: [45, 0] }, noop);
    assert.deepEqual(original, right);
    for (let i = 8192; i < rate - 8192; i += 13) approx(x[i], Math.cos(i * theta + Math.PI / 4), 0.0003);
  }
});
test('auto balances harmonic asymmetry, links a stereo pair and skips LFE when mixing surround', () => {
  const wave = Float32Array.from({ length: rate }, (_, i) => {
    const t = (i * 2 * Math.PI * 240) / rate;
    return (0.6 * Math.cos(t) + 0.25 * Math.cos(2 * t)) * Math.sin((Math.PI * i) / rate) ** 2;
  });
  const pair = [wave.slice(), wave.map((x) => -0.5 * x)];
  const mode = { kind: 'phase' as const, auto: true, linked: true, angles: [0] };
  const [a, b] = rotate(pair, rate, mode, noop).angles;
  assert.equal(a, b);
  assert.ok(Math.abs(a) > 80);
  approx(Math.max(...pair[0]), -Math.min(...pair[0]), 0.001);
  assert.ok(pair[0].every((v, i) => pair[1][i] === -0.5 * v));
  const silent = new Float32Array(rate);
  const multi = [wave.slice(), silent.slice(), wave.slice(), wave.map((v) => v * 10), silent.slice(), silent.slice()];
  const linked = rotate(
    multi.map((x) => x.slice()),
    rate,
    mode,
    noop,
  );
  assert.equal(linked.planes.length, 2);
  assert.equal(linked.angles[3], 0);
  approx(linked.planes[0][23000], pair[0][23000] * (1 + Math.SQRT1_2));
  const { angles, planes: stereo } = rotate(multi, rate, { ...mode, linked: false }, noop);
  assert.ok(Math.abs(angles[0]) > 80);
  assert.deepEqual([angles[1], angles[3]], [0, 0]);
  assert.equal(stereo.length, 2);
  approx(stereo[0][23000], pair[0][23000] * (1 + Math.SQRT1_2));
  approx(stereo[1][23000], pair[0][23000] * Math.SQRT1_2);
});
const area: SelectionArea = {
  id: 's',
  type: 'rectangle',
  startX: 0.2,
  endX: 0.5,
  startY: 0.2,
  endY: 0.6,
  coordinateSpace: 'channel-local',
  channels: 'all',
};
test('edge grabs honor stereo pane scale, reversed bounds, touch slop, time-only and frequency-only axes', () => {
  const view = { startX: 0.1, endX: 0.6 };
  const hit = hitSelection([area], 2, view, { x: 0.81, y: 0.81 }, 1000, 700, true);
  assert.equal(hit.cursor, 'nwse-resize');
  const resized = resizeSelection(hit, view, 0.2, 0.1, 2);
  approx(resized.endX, 0.6);
  approx(resized.endY, 0.8);
  assert.equal(hitSelection([area], 2, view, { x: 0.81, y: 0.81 }, 1000, 700, false), null);
  const time = hitSelection(
    [{ ...area, type: 'time', startX: 0.5, endX: 0.2 }],
    2,
    view,
    { x: 0.8, y: 0.35 },
    1000,
    700,
    false,
  );
  assert.equal(time.x, 'startX');
  assert.equal(time.y, undefined);
  const freq = hitSelection([{ ...area, type: 'frequency' }], 2, view, { x: 0.5, y: 0.1 }, 1000, 700, false);
  assert.equal(freq.x, undefined);
  assert.equal(freq.y, 'startY');
  assert.equal(hitSelection([area], 2, { startX: 0.3, endX: 0.7 }, { x: 0, y: 0.2 }, 1000, 700, false), null);
});
test('find similar locates quieter repetitions, excludes existing regions and rejects a different note', async () => {
  const x = new Float32Array(rate * 8);
  for (const [offset, hz, vol] of [
    [0.5, 440, 1],
    [2.5, 440, 0.7],
    [4.5, 1600, 1],
    [6.5, 440, 1],
  ]) {
    for (let i = 0; i < rate; i++)
      x[rate * offset + i] = vol * Math.cos((2 * Math.PI * hz * i) / rate) * Math.sin((Math.PI * i) / rate) ** 2;
  }
  const { spectrogram: s } = await processAudioToSpectrogram(PcmAudio.fromChannels([x], rate));
  const build = buildGrid(s.frames, s.channels, x.length);
  for (const tile of s.tiles) build.append(tile.levels);
  const grid = build.finish();
  const seed = { ...area, type: 'time' as const, startX: 0.5 / 8, endX: 1.5 / 8, startY: 0, endY: 1 };
  const hits = findSimilar(grid, [seed], true).filter((h) => h.score >= 85);
  assert.equal(hits.length, 2);
  approx(hits[0].dx * 8, 6, 0.015);
  approx(hits[1].dx * 8, 2, 0.015);
  const existing = shiftedRegion(seed, hits[0], 'existing');
  assert.equal(findSimilar(grid, [existing, seed], true).filter((h) => h.score >= 85).length, 1);
});
test('a cross-band match preserves a freehand mask and narrows to the original band on request', () => {
  const grid = buildGrid(160, 1);
  const levels = new Uint16Array(160 * 1024);
  for (const [x, y] of [
    [16, 128],
    [96, 640],
  ])
    for (let i = 0; i < 32; i++) for (let j = 0; j < 128; j++) levels[(x + i) * 1024 + y + j] = 32000 + i * 10 + j;
  grid.append(levels);
  const data = grid.finish();
  const points = [
    { x: 0.1, y: 0.125 },
    { x: 0.3, y: 0.125 },
    { x: 0.3, y: 0.25 },
    { x: 0.1, y: 0.25 },
    { x: 0.1, y: 0.125 },
  ];
  const seed = { ...area, type: 'lasso' as const, startX: 0.1, endX: 0.3, startY: 0.125, endY: 0.25, points };
  assert.equal(findSimilar(data, [seed], false).length, 0);
  const hit = findSimilar(data, [seed], true)[0];
  assert.ok(hit.score > 98);
  const next = shiftedRegion(seed, hit, 'hit');
  approx(next.points[1].x, 0.8, 0.01);
  approx(next.points[1].y, 0.625, 0.01);
  assert.equal(next.id, 'hit');
  assert.equal(seed.points[1].x, 0.3);
});
test('EQ analysis bus carries dry, gain-adjusted samples, leaving speaker output processed once', async () => {
  const script = await readFile(new URL('../../../public/xpectrum-audio-worklet.js', import.meta.url), 'utf8');
  const port = { onmessage: null, postMessage: noop };
  let player;
  runInNewContext(script, {
    AudioWorkletProcessor: class {
      port = port;
    },
    sampleRate: rate,
    registerProcessor: (_, ctor) => {
      player = new ctor();
    },
  });
  const send = (data) => port.onmessage({ data });
  send({ type: 'load', channels: [new Float32Array(256).fill(0.2)], length: 256 });
  send({ type: 'play', session: 1, gain: 2, eq: [[0.5, 0, 0, 0, 0]] });
  const wet = [new Float32Array(128)],
    dry = [new Float32Array(128)];
  player.process([], [wet, dry]);
  approx(wet[0][64], 0.2);
  approx(dry[0][64], 0.4);
  const x = Float32Array.from({ length: 8192 }, (_, i) => Math.cos((i * Math.PI) / 32));
  const input = PcmAudio.fromChannels([x, x.map((v) => -v)], rate);
  const trace = sourceSpectrum(rate, 20, 22000, 420);
  approx(Math.max(...trace(input, 8192, -4, 2)), -4, 0.01);
});
