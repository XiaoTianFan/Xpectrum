import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createStretch } from '../../../dsp/stretch.mjs';
import { PcmAudio } from './pcm';
import { toolsFor } from '../processors/model';
import { retime, timeReader } from '../processors/retime';
import { neutralTime, type Pitch, type Stretch } from '../processors/warp';
import { simdRate } from '../processors/varispeed';

const rate = 48000;
const { pitch, stretch } = toolsFor(rate);
const wasm = await readFile(new URL('./varispeed.wasm', import.meta.url));
const convert = simdRate((await WebAssembly.instantiate(wasm)).instance);
const full = (x: Float32Array[]) => ({ start: 0, end: x[0].length });
const run = async (x: Float32Array[], opt: Pitch | Stretch, sr = rate, scalar = false) =>
  (
    await retime(
      x,
      sr,
      opt,
      full(x),
      () => {},
      () => createStretch(scalar),
      convert,
    )
  ).planes;
const tone = (f: number, n = rate, sr = rate, offset = 0) =>
  Float32Array.from({ length: n }, (_, i) => Math.sin(offset + (2 * Math.PI * f * i) / sr));
const peak = (x: Float32Array) => x.reduce((a, v) => Math.max(a, Math.abs(v)), 0);

test('shifts fractional pitches and removes notes above output Nyquist before they can fold back', async () => {
  for (const [hz, shift, cents] of [
    [55, -12, 0],
    [440, 3, 17],
    [220, 12, -23],
  ]) {
    const [y] = await run([tone(hz, 2 * rate)], { ...pitch, semitones: shift, cents });
    const f = hz * 2 ** ((shift + cents / 100) / 12);
    // Demodulate two long windows, and compare phase a second apart.
    function phasor(start: number) {
      let a = 0,
        b = 0;
      for (let i = 0; i < rate / 2; i++) {
        const p = start + i;
        const x = y[p] * (1 - Math.cos((4 * Math.PI * i) / rate));
        a += x * Math.cos((2 * Math.PI * f * p) / rate);
        b += x * Math.sin((2 * Math.PI * f * p) / rate);
      }
      assert.ok(Math.abs((4 * Math.hypot(a, b)) / rate - 1) < 0.015);
      return Math.atan2(b, a);
    }
    const diff = phasor(1.25 * rate) - phasor(0.25 * rate);
    const delta = Math.atan2(Math.sin(diff), Math.cos(diff)) / (2 * Math.PI);
    assert.ok(Math.abs(1200 * Math.log2(1 + delta / f)) < 0.5, hz + ' Hz error ' + delta);
  }
  const [rejected] = await run([tone(16063)], { ...pitch, semitones: 12 });
  assert.ok(peak(rejected.subarray(rate / 4, (3 * rate) / 4)) < 1e-5);
});

test('a pitch slide across zero follows the integrated frequency law in both directions', async () => {
  const f = 440,
    n = rate * 2;
  const line = [
    { x: 0, y: -8 },
    { x: 0.4, y: 11 },
    { x: 0.7, y: -10 },
    { x: 1, y: 7 },
  ];
  const [s, c] = await run([tone(f, n), tone(f, n, rate, Math.PI / 2)], { ...pitch, line });
  for (let j = 1; j < line.length; j++) {
    const a = line[j - 1],
      b = line[j];
    let prev = 0;
    for (let i = Math.round(a.x * n) + 4800; i < Math.round(b.x * n) - 4800; i += 960) {
      const height = (p: number) => a.y + ((p / n - a.x) * (b.y - a.y)) / (b.x - a.x);
      const phase = Math.atan2(s[i], c[i]);
      assert.ok(Math.abs(Math.hypot(s[i], c[i]) - 1) < 0.015);
      if (prev) {
        const expected =
          (2 * Math.PI * f * n * (b.x - a.x) * 12 * (2 ** (height(i) / 12) - 2 ** (height(i - 960) / 12))) /
          (rate * (b.y - a.y) * Math.LN2);
        const diff = phase - prev - expected;
        assert.ok(Math.abs(Math.atan2(Math.sin(diff), Math.cos(diff))) < 0.015, 'phase error near sample ' + i);
      }
      prev = phase;
    }
  }
});

test('large stretch ratios keep each attack at the mapped time without extra echoes', async () => {
  const x = new Float32Array(rate);
  const hits = [5401, 13276, 23212, 38693];
  for (const i of hits) x[i] = 1;
  for (const percent of [25, 50, 125, 200, 300, 400]) {
    const [y] = await run([x], { ...stretch, percent });
    assert.equal(y.length, Math.round((rate * percent) / 100));
    for (const j of hits) {
      const i = Math.round((j * percent) / 100);
      const d = Math.min(24, Math.max(2, Math.round(percent * 0.04)));
      const amplitude = peak(y.subarray(i - d, i + d + 1));
      assert.ok(amplitude > 0.3 && amplitude < 1.4, percent + '% peak ' + amplitude);
      y.fill(0, i - 240, i + 241);
    }
    assert.ok(peak(y) < 0.06, percent + '% echo ' + peak(y));
  }
});

test('sub-bass does not turn into a DC offset when slowed', async () => {
  for (const sr of [8000, 44100, 48000, 96000]) {
    const [y] = await run([tone(20, sr, sr, 0.1)], { ...stretch, percent: 200 }, sr);
    const mid = y.subarray(sr / 4, sr * 1.75);
    const mean = mid.reduce((sum, x) => sum + x, 0) / mid.length;
    const rms = Math.sqrt(mid.reduce((sum, x) => sum + x * x, 0) / mid.length);
    assert.ok(Math.abs(mean) < 0.008 && Math.abs(rms - Math.SQRT1_2) < 0.01, sr + ' Hz DC ' + mean + ' RMS ' + rms);
  }
});

test('scalar and SIMD agree on cascades, with stable level ratios and a silent third channel', async () => {
  for (const sr of [16000, 48000, 192000]) {
    const x = tone(210, Math.round(sr * 0.49), sr);
    const channels = [x, x.map((v) => -v * 0.5), new Float32Array(x.length)];
    const effect = { ...pitch, semitones: 19, cents: 11 };
    const fast = await run(channels, effect, sr);
    assert.deepEqual(fast, await run(channels, effect, sr, true));
    const [a, b, silent] = fast;
    assert.ok(a.every((v, i) => Math.abs(v * 0.5 + b[i]) < 2e-6));
    assert.equal(peak(silent), 0);
    assert.ok(peak(a) > 0.7);
  }
});

test('neutral intervals use exact original samples, with no phase null at the join', async () => {
  assert.equal(
    neutralTime({
      ...pitch,
      semitones: 4,
      line: [
        { x: 0, y: -4 },
        { x: 1, y: -4 },
      ],
    }),
    true,
  );
  const channels = [tone(440, 2 * rate), tone(440, 2 * rate, rate, Math.PI / 2)];
  const line = [
    { x: 0, y: 0 },
    { x: 0.35, y: 0 },
    { x: 0.5, y: -1 },
    { x: 0.65, y: 0 },
    { x: 1, y: 0 },
  ];
  const opt = { ...pitch, line };
  const [a, b] = await run(channels, opt);
  assert.deepEqual(a.subarray(0, rate / 2), channels[0].subarray(0, rate / 2));
  assert.deepEqual(a.slice(-rate / 2), channels[0].slice(-rate / 2));
  for (let i = 1.3 * rate; i < 1.5 * rate; i++) assert.ok(Math.abs(Math.hypot(a[i], b[i]) - 1) < 0.04);
  const reader = await timeReader(PcmAudio.fromChannels(channels, rate), opt, full(channels), createStretch, convert);
  for (let i = 0; i < a.length; i += 1147) {
    const n = Math.min(1147, a.length - i);
    assert.deepEqual(reader.read(i, n)[0], a.slice(i, i + n));
  }
});

test('seeking back in a stateful preview cannot splice a stale future page into uninterrupted playback', async () => {
  const channels = [tone(454, 2 * rate)];
  const effect = { ...stretch, percent: 120 };
  const reader = await timeReader(
    PcmAudio.fromChannels(channels, rate),
    effect,
    full(channels),
    createStretch,
    convert,
  );
  const stream = PcmAudio.stream(rate, 1, reader.size, reader.chunk, reader.read, 'continuous');
  stream.read(0, reader.chunk * 9, reader.chunk * 2);
  const [rendered] = await run(channels, effect);
  // Compare exact samples, including the previously requested page.
  assert.deepEqual(stream.read(0), rendered);
});
