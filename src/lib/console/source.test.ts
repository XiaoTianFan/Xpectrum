import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { PcmAudio } from '../dsp/pcm';
import { buildBank, printWindow, transferBank } from './bank';
import { buildPlan } from './graph';
import { type Library, newClip, newProject, newTrack } from './model';
import { Mixer, warmInserts, type Planes } from './render';
import { makeFilter, Readers, SLAB, type Source } from './source';

const bytes = new Uint8Array(readFileSync(new URL('../dsp/console.wasm', import.meta.url)));
const signal = new AbortController().signal;
const simd = async () => bytes;

function convert(samples: Planes, rate: number, to: number, size: number, kernel?: Uint8Array) {
  const length = samples[0].length;
  const frames = Math.round((length * to) / rate);
  const blocks: Planes[] = [];
  for (let i = 0; i < length; i += SLAB) blocks.push(samples.map((p) => p.subarray(i, i + SLAB)));
  const source: Source = { length, blocks, filter: makeFilter(rate, to, kernel) };
  const reader = new Readers(size).get(source);
  const output = [new Float32Array(frames), new Float32Array(frames)];
  for (let i = 0; i < frames; ) {
    const n = reader.read(i, Math.min(size, frames - i));
    output[0].set(reader.left.subarray(reader.offset, reader.offset + n), i);
    output[1].set(reader.right.subarray(reader.offset, reader.offset + n), i);
    i += n;
  }
  return output;
}

test('streaming SIMD and scalar stereo honor phase, arbitrary quanta and source page boundaries', () => {
  assert.ok(WebAssembly.validate(bytes));
  const signals = [0.27, 0.92].map((omega) =>
    Float32Array.from({ length: SLAB + 731 }, (_, i) => 1.4 * Math.sin(i * omega)),
  );
  for (const [from, to] of [
    [44100, 48000],
    [48000, 44100],
    [96000, 48000],
    [48000, 96000],
    [47999, 48000],
  ]) {
    const expected = convert(signals, from, to, 2048, bytes);
    const actual = convert(signals, from, to, 127, bytes);
    const scalar = convert(signals, from, to, 583);
    assert.deepEqual(actual, expected);
    for (let c = 0; c < 2; c++) {
      let error = 0;
      for (let i = 0; i < expected[c].length; i++) error = Math.max(error, Math.abs(expected[c][i] - scalar[c][i]));
      assert.ok(error < 8e-7, 'maximum SIMD vs scalar error ' + error);
    }
  }
});

test('rational conversion retains high-frequency tones and suppresses alias products', () => {
  for (const [rate, to, f] of [
    [44100, 48000, 18000],
    [48000, 44100, 18000],
    [44100, 48000, 20000],
    [48000, 44100, 23000],
    [96000, 48000, 30000],
    [96000, 8000, 6000],
  ]) {
    const value = (i: number, r: number) => 0.85 * Math.sin((2 * Math.PI * f * i) / r + 0.71);
    const tone = Float32Array.from({ length: rate / 4 }, (_, i) => value(i, rate));
    const [out] = convert([tone], rate, to, 128, bytes);
    let energy = 0,
      projected = 0,
      power = 0;
    const pad = to / 20;
    for (let i = pad; i < out.length - pad; i++) {
      const a = value(i, to);
      energy += a * a;
      projected += a * out[i];
      power += out[i] ** 2;
    }
    if (f > to / 2) {
      assert.ok(10 * Math.log10(power / energy) < -120, 'stop band rejection at ' + f);
    } else {
      const gain = projected / energy;
      assert.ok(Math.abs(20 * Math.log10(gain)) < 0.001, 'pass band at ' + f);
      let residual = 0;
      for (let i = pad; i < out.length - pad; i++) residual += (out[i] - value(i, to) * gain) ** 2;
      assert.ok(10 * Math.log10(residual / energy) < -124, 'residual at ' + f);
    }
  }
});

function arrangement(rate: number) {
  const p = newProject(),
    lib: Library = new Map();
  const t = newTrack('audio', 1);
  p.tracks.unshift(t);
  const data = Float32Array.from({ length: 7 * SLAB + 339 }, (_, i) => Math.sin(i * 0.04) + 0.25 * Math.sin(i * 0.42));
  const buffer = PcmAudio.fromChannels([data, data.map((x) => -0.7 * x)], rate);
  lib.set(1, { id: 1, name: 'test', color: t.color, buffer, version: '1' });
  const first = newClip(t.id, 1, 0);
  first.offset = 0.12345;
  first.fadeOut = 8;
  p.clips = [first];
  return { p, t, lib, buffer };
}
test('short native and mixed-rate prints load just the intersecting slabs, including sinc margins and fades', async () => {
  for (const rate of [44100, 48000, 96000]) {
    const { p, lib, buffer } = arrangement(rate);
    const plan = buildPlan(p, lib, 48000);
    const center = Math.round((4 * SLAB * 48000) / rate) - plan.channels[0].voices[0].delta;
    const range = { first: center - 171, end: center + 182 };
    const cut = printWindow(plan, range);
    const sparse = await buildBank(cut, lib, signal, () => {}, simd, undefined, range);
    assert.equal((sparse.get(1) as Source).blocks.filter(Boolean).length, 2);
    const transferred = structuredClone(sparse, { transfer: transferBank(sparse) });
    const full = await buildBank(plan, lib, signal, () => {}, simd);
    const a = new Mixer(plan, full),
      b = new Mixer(cut, transferred);
    a.process(range.first, 353);
    b.process(range.first, 353);
    assert.deepEqual(a.master.left, b.master.left);
    assert.deepEqual(a.master.right, b.master.right);
    assert.ok(
      buffer.read(0, 0, 128).some((x) => x !== 0),
      'history survived transfer',
    );
  }
});

test('range print preserves the full EQ and delay history across cuts on a different sample grid', async () => {
  const { p, t, lib } = arrangement(44100);
  Object.assign(t.mix.fx, { highpass: 50, echo: 54, feedback: 63, delayMs: 494 });
  const plan = buildPlan(p, lib, 48000);
  const range = { first: 240511, end: 241003 };
  const cut = printWindow(plan, range);
  const sparse = await buildBank(cut, lib, signal, () => {}, simd, undefined, range);
  const full = await buildBank(plan, lib, signal, () => {}, simd);
  const a = new Mixer(plan, full),
    b = new Mixer(cut, sparse);
  for (const m of [a, b]) {
    warmInserts(m, range.first, () => {});
    m.process(range.first, 492);
  }
  assert.deepEqual(a.master.left, b.master.left);
  assert.deepEqual(a.master.right, b.master.right);
});

test('read-ahead misses, busy pages, evictions and alternating seek targets cannot produce stale or partial samples', async () => {
  const { Consumer, PAGE, reserveAhead, fillAhead } = await import('./ahead');
  const cache = reserveAhead(2, new Int32Array(new SharedArrayBuffer(8)));
  const reader = new Consumer(cache, 2);
  const out = [new Float32Array(128), new Float32Array(128)];
  const limit = PAGE * 10 + 31;
  const read = (first: number, n = 128) => reader.read(first, n, limit, out[0], out[1]);
  const render = (start: number, end: number, planes: Planes, offset: number) => {
    assert.equal(read(start), false);
    for (let i = start; i < end; i++) {
      planes[0][offset + i - start] = i;
      planes[1][offset + i - start] = -i;
    }
  };
  for (const page of [1, 2, 5, 0, 4, 10]) {
    const i = page * PAGE;
    for (let j = 0; j < 33; j++) read(i);
    fillAhead(cache, 2, limit, 0, render);
    const n = page === 10 ? 31 : 128;
    assert.equal(read(i, n), true);
    assert.equal(out[0][n - 1], i + n - 1);
    assert.equal(out[1][n - 1], -(i + n - 1));
    if (page >= 4) assert.equal(read(i - PAGE * 4), false);
    assert.equal(read(i + PAGE - 1), false);
  }
  const incompatible = new Consumer(cache, 1);
  assert.equal(incompatible.read(PAGE * 10, 31, limit, out[0], out[1]), false);
});

test('the precomputed coefficient table is shared by equivalent ratios without changing fallback behavior', () => {
  const a = makeFilter(44100, 48000, bytes),
    b = makeFilter(88200, 96000);
  assert.equal(a.weights, b.weights);
  assert.equal(a.simd, bytes);
  assert.equal(b.simd, undefined);
  assert.notEqual(b.weights, makeFilter(48000, 44100).weights);
});
