import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PcmAudio } from './pcm';
import { hardwareBlock, hardwarePrefix, openWindow } from '../listening/window';
import { defaultMic, defaultSystems, type Hardware } from '../listening/hardware';
import { systemPath, systemPreset } from '../listening/systems';
import { micPath, micPreset } from '../listening/microphones';
import { emulate } from '../listening/acoustics';
import { character } from '../listening/character';
import { flutter } from '../listening/transport';
import { toneStage, roomField } from '../listening/stage';
import { simdConvolution } from '../processors/convolution';
import { simdOversampler } from '../processors/oversample';

const moduleFor = (file: string) =>
  new WebAssembly.Module(readFileSync(new URL('./' + file + '.wasm', import.meta.url)));
const filters = moduleFor('convolution');
const engines = {
  convolution: simdConvolution(new WebAssembly.Instance(filters), filters),
  oversampler: simdOversampler(new WebAssembly.Instance(moduleFor('oversample'))),
};
const noop = () => {};
const sr = 44100;
const n = sr * 17 + 7;
const x = Float32Array.from(
  { length: n },
  (_, i) => 0.48 * Math.sin(i * 0.16) + 0.23 * Math.sin(i * 0.023) + 0.09 * Math.cos(0.8 * i),
);
const dry = [x, x.map((p, i) => p * 0.4 + 0.34 * Math.sin(0.91 * i))];
const audio = PcmAudio.fromChannels(dry, sr);

test('a partial window is bounded and belongs only to its source and settings, even across a canceled render', () => {
  const v = defaultMic;
  assert.equal(openWindow(audio, { ...v, match: true }, 0), undefined);
  const one = openWindow(audio, v, 72),
    a = one.range.from;
  assert.ok(a > 0 && a < n * 0.72 && one.range.to <= n);
  assert.equal(hardwarePrefix(audio, v), undefined);
  assert.throws(() => one.add(0, dry), /Incomplete/);
  assert.throws(() => one.add(a, [x]), /Incomplete/);
  const block = dry.map((p) => p.slice(a, a + hardwareBlock).map((y) => -y));
  one.add(a, block);
  const { buffer, partial } = hardwarePrefix(audio, v);
  assert.equal(partial.through, a + hardwareBlock);
  assert.equal(buffer.streaming, true);
  assert.equal(hardwarePrefix(audio, { ...v }), undefined);
  assert.equal(hardwarePrefix(PcmAudio.fromChannels(dry, sr), v), undefined);
  for (const c of [0, 1]) {
    assert.deepEqual(buffer.read(c, a, hardwareBlock), block[c]);
    assert.deepEqual(buffer.read(c, a - hardwareBlock, hardwareBlock), dry[c].slice(a - hardwareBlock, a));
  }
  const two = openWindow(audio, defaultSystems, 0);
  two.add(0, block);
  one.close();
  assert.equal(hardwarePrefix(audio, v), undefined);
  assert.ok(hardwarePrefix(audio, defaultSystems));
  two.close();
  assert.equal(hardwarePrefix(audio, defaultSystems), undefined);
});
test('progressively published samples include trim and agree with the final render, including filter and transport history', () => {
  const models: Hardware[] = [
    defaultSystems,
    systemPreset('Concert hall'),
    systemPreset('Plastic mini'),
    systemPreset('Worn cassette'),
    micPreset('Diamond 47'),
    micPreset('Berlin 103'),
  ];
  for (const item of models) {
    const v = { ...item, trim: -2.3, drive: 8 };
    const path = v.kind === 'microphone' ? micPath(v) : systemPath(v);
    const actual = dry.map((p) => p.slice());
    const published = actual.map(() => new Float32Array(n));
    let ready = 0;
    emulate(actual, sr, v, path, engines, noop, (from, to) => {
      assert.equal(from, ready);
      for (const c of [0, 1]) published[c].set(actual[c].subarray(from, to), from);
      ready = to;
    });
    assert.equal(ready, n);
    assert.deepEqual(published, actual);
    // Independently complete each stage before starting the next one.
    const planes = dry.map((p) => p.slice());
    if (path.stage?.width !== undefined) {
      for (let i = 0; i < n; i++) {
        const m = 0.5 * (planes[0][i] + planes[1][i]);
        const side = 0.5 * path.stage.width * (planes[0][i] - planes[1][i]);
        planes[0][i] = m + side;
        planes[1][i] = m - side;
      }
    }
    const work = path.stage?.width === 0 ? [planes[0]] : planes;
    if (v.kind === 'microphone') toneStage(work, sr, path.tone, engines.convolution);
    character(work, sr, path.nonlinear, v, engines.oversampler);
    if (path.wow) flutter(work, sr, path.wow);
    if (v.kind === 'systems') toneStage(work, sr, path.tone, engines.convolution, path.stage);
    if (work.length === 1) planes[1].set(planes[0]);
    if (path.cabinet) roomField(planes, sr, path.cabinet, noop);
    const gain = 10 ** (v.trim / 20);
    for (let c = 0; c < 2; c++)
      for (let i = 0; i < n; i++) {
        if (Math.fround(planes[c][i] * gain) !== actual[c][i]) assert.fail(v.model + ' changed sample ' + i);
      }
  }
});
test('a loudness-dependent render never publishes an uncorrected block', () => {
  const v = { ...defaultSystems, match: true };
  const { hardware } = emulate(
    dry.map((p) => p.slice(0, sr * 2)),
    sr,
    v,
    systemPath(v),
    engines,
    noop,
    () => assert.fail('early output'),
  );
  assert.ok(Math.abs(hardware.output - hardware.input) < 0.1);
});
