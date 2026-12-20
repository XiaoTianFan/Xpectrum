import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PcmAudio } from './pcm';
import { toolsFor } from '../processors/model';
import { retime, timeReader } from '../processors/retime';
import { makeWarp, mapTime, stretchFrames, type Stretch } from '../processors/warp';
import { portableRate, simdRate, type Converter } from '../processors/varispeed';

const rate = 48000;
const wasm = await readFile(new URL('./varispeed.wasm', import.meta.url));
const fast = simdRate((await WebAssembly.instantiate(wasm)).instance);
const portable = portableRate();
const opts = { ...toolsFor(rate).stretch, preserve: false };
const init = async (): Promise<never> => {
  throw Error('Unexpected spectral initialization');
};
const run = (x: Float32Array[], v: Stretch, dsp: Converter) =>
  retime(x, rate, v, { start: 0, end: x[0].length }, () => {}, init, dsp);
const tone = (n: number, w: number) => Float32Array.from({ length: n }, (_, i) => Math.sin(Math.PI * w * i + 0.27));

test('variable-length rate filters pass upper treble and suppress folding at the new Nyquist frequency', async () => {
  for (const speed of [1.25, 2.3, 4, 8]) {
    const n = rate / 4;
    const effect = { ...opts, percent: 100 / speed };
    const scale = n / stretchFrames(effect, n);
    const x = tone(n, 0.9 / scale),
      y = tone(n, 1.001 / scale);
    for (const dsp of [fast, portable]) {
      const {
        planes: [a, b],
      } = await run([x, y], effect, dsp);
      let pass = 0,
        stop = 0;
      for (let i = 256; i < a.length - 256; i++) {
        pass += (a[i] - Math.sin(0.9 * Math.PI * i + 0.27)) ** 2;
        stop += b[i] * b[i];
      }
      assert.ok(pass / (a.length - 512) < 1e-11, 'passband at ' + speed);
      assert.ok(stop / (a.length - 512) < 1e-11, 'stopband at ' + speed);
    }
  }
});

test('continuous varispeed follows the integrated curve at sample precision in both directions', async () => {
  const length = 2 * rate;
  const x = tone(length, 0.215);
  const opt = {
    ...opts,
    mode: 'curve' as const,
    percent: 50,
    curve: [
      { x: 0, y: 0 },
      { x: 1, y: -1 },
    ],
  };
  const span = { start: 0, end: length };
  const reference = makeWarp(opt, span, rate, length);
  const {
    planes: [y],
  } = await run([x], opt, fast);
  let error = 0;
  for (let i = 256; i < y.length - 256; i++) {
    const source = length * (2 ** (i / y.length) - 1);
    assert.ok(Math.abs(source - mapTime(reference, i / rate, true) * rate) < 1e-7);
    assert.ok(Math.abs(i - mapTime(reference, source / rate) * rate) < 1e-7);
    error += (y[i] - Math.sin(0.215 * Math.PI * source + 0.27)) ** 2;
  }
  assert.ok(error / (y.length - 512) < 1e-11);
});

test('absolute-phase seeks match full renders across dense automation and stereo cancellation', async () => {
  const n = 37267;
  const x = tone(n, 0.119);
  const channels = [x, x.map((v) => -0.5 * v)];
  const opt = {
    ...opts,
    mode: 'curve' as const,
    percent: 78,
    curve: Array.from({ length: 126 }, (_, j) => ({ x: j / 125, y: 0.9 * Math.sin(0.63 * j) })),
  };
  const reader = await timeReader(PcmAudio.fromChannels(channels, rate), opt, { start: 0, end: n }, init, fast);
  const {
    planes: [l, r],
  } = await run(channels, opt, fast);
  const {
    planes: [other],
  } = await run([x], opt, portable);
  assert.ok(l.every((v, i) => Number.isFinite(v) && v * -0.5 === r[i] && Math.abs(v - other[i]) < 2e-6));
  for (const start of [l.length - 627, 557, 0, 14988]) {
    const length = Math.min(6321, l.length - start);
    assert.deepEqual(reader.read(start, length)[0], l.slice(start, start + length));
  }
});

test('sample-aligned unity regions and constant file edges survive the rate conversion', async () => {
  const n = rate * 0.5;
  const pins = [
    { x: 0, y: 0 },
    { x: 0.4, y: 0.4 },
    { x: 0.55, y: 0.7 },
    { x: 1, y: 1 },
  ];
  const x = tone(n, 0.98);
  const {
    planes: [y],
  } = await run([x], { ...opts, pins }, fast);
  assert.deepEqual(y.slice(0, n * 0.4 - 200), x.slice(0, n * 0.4 - 200));
  for (const length of [1, 5, 33, 32769]) {
    const dc = new Float32Array(length).fill(0.25);
    const {
      planes: [out],
    } = await run([dc], { ...opts, percent: 200 }, fast);
    assert.ok(out.every((v) => Math.abs(v - 0.25) < 2e-6));
  }
});

test('fractional tape speeds preserve exact samples across pages with different left margins', async () => {
  const source = tone(36000, 0.81);
  const effect = { ...opts, percent: 120 };
  for (const converter of [fast, portable]) {
    const reader = await timeReader(
      PcmAudio.fromChannels([source], rate),
      effect,
      { start: 0, end: source.length },
      init,
      converter,
    );
    const whole = reader.read(0, 4096)[0];
    for (const offset of [1, 59, 172, 420, 504, 1061]) {
      assert.deepEqual(reader.read(offset, 768)[0], whole.subarray(offset, offset + 768));
    }
  }
});
