import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { javascriptKernel, wasmKernel } from './kernel';
import { learnRoom } from '../processors/roomProfile';
import { roomSettings, roomBands, responseAt, decayAt } from '../processors/roomCurve';
import { defaultDereverb, dereverb } from '../processors/envelope';

const fft = wasmKernel(
  (await WebAssembly.instantiate(await readFile(new URL('./kernel.wasm', import.meta.url)))).instance,
);
const js = javascriptKernel();
const noop = () => {};
const rate = 48000;
function response(rate: number, decay: number, bright = decay, early = 26, seed = 42) {
  const rand = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32 - 0.5;
  let low = 0;
  const a = 1 - Math.exp((-2 * Math.PI * 560) / rate);
  return Float32Array.from({ length: Math.round((0.6 + Math.max(decay, bright) / 1000) * rate) }, (_, j) => {
    const ms = (1000 * j) / rate - 200;
    if (ms <= 0) return ms === 0 ? 0.65 : 0;
    const z = rand();
    low += a * (z - low);
    if (ms < early) return ms === 15 ? 0.2 : 0;
    return 0.038 * Math.sqrt(48000 / rate) * (low * 10 ** ((-3 * ms) / decay) + (z - low) * 10 ** ((-3 * ms) / bright));
  });
}
test('an isolated decay is recovered across file rates, including short tails and opposite polarity', () => {
  for (const hz of [8000, 16000, 24000, 44100, 48000, 96000, 192000]) {
    for (const t of [160, 700, 1870, 3550]) {
      const x = response(hz, t);
      const room = learnRoom([x, x.map((v) => -v)], hz, fft);
      assert.ok(room.measured);
      assert.equal(room.measured.peaks[0], 0);
      assert.ok(Math.abs(room.decay - t) <= Math.max(10, t * 0.05), hz + ' Hz ' + t + ' ms -> ' + room.decay);
      const bands = roomBands(room, defaultDereverb);
      assert.ok(bands.every((b) => Number.isFinite(b.decay) && b.decay > 0 && b.level < 0));
      const rms = -20 * Math.log10(((0.65 * Math.sqrt(12)) / 0.038) * Math.sqrt(hz / 48000));
      assert.ok(Math.abs(responseAt(bands, 0) - rms) < 1.5, hz + ' Hz ' + t + ' ms level ' + responseAt(bands, 0));
      assert.ok(responseAt(bands, t) < responseAt(bands, 0) - 50);
      assert.equal(decayAt(bands, 0), bands[0].decay);
      assert.equal(decayAt(bands, hz), bands.at(-1).decay);
    }
  }
});

test('a second clap cannot contaminate an earlier measured impulse or its band profile', () => {
  const a = response(rate, 550),
    b = response(rate, 1400);
  const x = new Float32Array(rate * 6);
  x.set(a);
  x.set(
    b.map((v) => v * 0.8),
    rate * 3,
  );
  const initial = learnRoom([x], rate, fft);
  const selected = learnRoom([x], rate, fft, [{ start: 3 * rate, end: x.length }]);
  assert.ok(initial.measured && selected.measured);
  assert.ok(Math.abs(initial.decay - 550) <= 20);
  assert.ok(Math.abs(selected.decay - 1400) <= 30);
  assert.ok(initial.bands.every((b) => b.decay < 675));
  assert.ok(selected.bands.every((b) => b.decay > 1200));
  const effective = roomSettings(defaultDereverb, selected);
  assert.equal(effective.decay, selected.decay);
  assert.equal(effective.early, selected.early);
  assert.equal(roomSettings({ ...effective, mode: 'adjusted', decay: 1200 }, selected).decay, 1200);
});

test('ordinary decays without a direct impulse use octave evidence, portable and accelerated', () => {
  const x = response(rate, 1150).slice(Math.round(0.23 * rate));
  const a = learnRoom([x], rate, fft),
    b = learnRoom([x], rate, js);
  assert.equal(a.measured, undefined);
  assert.ok(a.confidence > 0.65 && Math.abs(a.decay - 1150) < 135);
  assert.equal(b.decay, a.decay);
  assert.ok(a.bands.every((v, i) => Math.abs(v.decay - b.bands[i].decay) < 0.1));
});

test('a neutral or uninformative recording has no fabricated room curve', () => {
  const x = Float32Array.from({ length: 3 * rate }, (_, i) => 0.8 * Math.sin((900 * Math.PI * i) / rate));
  const y = response(rate, 1200);
  for (const p of [
    learnRoom([x], rate, fft),
    learnRoom([new Float32Array(rate)], rate, fft),
    learnRoom([y.slice(0, 8)], rate, fft),
    learnRoom([y], rate, fft, []),
    learnRoom([y], rate, fft, [
      { start: 0, end: rate * 0.1 },
      { start: rate * 0.25, end: rate * 0.34 },
    ]),
  ]) {
    assert.equal(p.decay, 0);
    assert.deepEqual(p.bands, []);
    assert.equal(p.measured, undefined);
    assert.equal(roomSettings(defaultDereverb, p), defaultDereverb);
  }
});

test('smoothing changes both the per-band curve and the rendered tail without changing the stereo image', () => {
  const x = response(rate, 1050, 500);
  const room = learnRoom([x], rate, fft);
  const raw = { ...defaultDereverb, smoothing: 0 };
  const smooth = { ...raw, smoothing: 100 };
  const spread = (a: ReturnType<typeof roomBands>) => a[0].decay - a.at(-1).decay;
  assert.ok(spread(roomBands(room, raw)) > 180);
  assert.ok(spread(roomBands(room, smooth)) < 0.5 * spread(roomBands(room, raw)));
  const input = [x, x.map((v) => -v)];
  const dry = x.slice();
  const out = dereverb(input, rate, raw, noop, fft, room);
  const same = dereverb(input, rate, raw, noop, js, room);
  const alt = dereverb(input, rate, smooth, noop, fft, room);
  assert.deepEqual(x, dry);
  assert.ok(out.planes[0].every((v, i) => v === -out.planes[1][i] && Math.abs(v - same.planes[0][i]) < 1e-5));
  assert.ok(out.planes[0].some((v, i) => Math.abs(v - alt.planes[0][i]) > 1e-5));
  assert.deepEqual(dereverb(input, rate, { ...raw, reduction: 0 }, noop, fft, room).planes, input);
  const manual = { ...smooth, mode: 'manual' as const };
  assert.deepEqual(
    dereverb(input, rate, manual, noop, fft, room).planes,
    dereverb(input, rate, defaultDereverb, noop, fft).planes,
  );
});
