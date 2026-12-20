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
// Measure the central second on exact integer cycles. This catches
// small inharmonic sidebands even if the overall RMS level is right.
function amplitude(x: Float32Array, hz: number, sr = rate) {
  let re = 0,
    im = 0;
  const start = Math.floor((x.length - sr) / 2);
  for (let i = start; i < start + sr; ++i) {
    const angle = (i * hz * 2 * Math.PI) / sr;
    re += x[i] * Math.cos(angle);
    im += x[i] * Math.sin(angle);
  }
  return (2 * Math.hypot(re, im)) / sr;
}

test('one low sine is not a fundamental with extra partials from its own window', async () => {
  for (const hz of [31, 32, 38]) {
    const [out] = await run([tone(hz, rate, rate, 0.13)], { ...stretch, percent: 200 });
    assert.ok(Math.abs(amplitude(out, hz) - 1) < 0.003);
  }
});

test('a sustained pulse holds its crest, harmonic series and polarity through the file edges', async () => {
  for (const [sr, hz] of [
    [96000, 21],
    [48000, 38],
    [44100, 110],
    [48000, 350],
  ]) {
    const x = new Float32Array(sr);
    for (let h = 1; h <= 31; h += 2) {
      const phase = (2 * Math.PI * hz * h) / sr;
      for (let i = 0; i < sr; i++) x[i] += (0.4 * Math.sin(i * phase)) / h;
    }
    const input = [x, x.map((v) => -v)];
    const opt = { ...stretch, percent: 200 };
    const [left, right] = await run(input, opt, sr);
    assert.ok(Math.abs(20 * Math.log10(peak(left) / peak(x))) < 0.5, 'pulse ' + hz + ' Hz, peak ' + peak(left));
    assert.ok(left.every((v, i) => Math.abs(v + right[i]) < 2e-6));
    for (const h of [1, 3, 9, 17]) {
      const gain = (amplitude(left, h * hz, sr) * h) / 0.4;
      assert.ok(Math.abs(gain - 1) < 0.02, hz + ' Hz, harmonic ' + h + ' gain ' + gain);
    }
    if (hz === 38) {
      assert.deepEqual([left, right], await run(input, opt, sr, true));
      for (const [name, edit] of [
        ['fall', x.map((v, i) => v * Math.exp(-i / sr))],
        ['rise', x.map((v, i) => v * Math.min(1, i / 2400))],
      ] as const) {
        const [y] = await run([edit], opt, sr);
        assert.ok(peak(y) < peak(edit) * 1.1, name + ' edge ' + peak(y));
      }
    }
  }
});

test('a quiet independent voice close to a harmonic keeps its own pitch', async () => {
  for (const [root, offset] of [
    [38, 1],
    [110, 2],
    [220, 3],
    [588, 2],
  ]) {
    const quiet = 0.4 * 10 ** (-48 / 20);
    const hz = Math.round(3021 / root) * root + offset;
    const input = tone(hz, rate, rate, Math.PI / 2).map((v) => v * quiet);
    for (let h = 1; h <= 4; h++) {
      const s = tone(h * root, rate, rate, 0.331 * h * h);
      for (let i = 0; i < rate; i++) input[i] += (s[i] * 0.4) / h;
    }
    const [out] = await run([input], { ...stretch, percent: 200 });
    const db = 20 * Math.log10(amplitude(out, hz) / quiet);
    assert.ok(Math.abs(db) < 0.5, hz + ' Hz level changed by ' + db + ' dB');
  }
});
