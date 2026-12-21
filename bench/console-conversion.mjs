// Compare Console's old whole-file path with both streaming implementations.
// Measure gain and residual separately. In the stopband report total output
// power, including aliases. No hardware output or browser decoding involved.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Readers, SLAB, makeFilter } from '../src/lib/console/source.ts';
import { audioBridge, recurrentEngine } from '../src/lib/stems/recurrent.ts';
import { chunks } from '../src/lib/dsp/resample.ts';

const bytes = async (name) =>
  new Uint8Array(await readFile(new URL('../src/lib/dsp/' + name + '.wasm', import.meta.url)));
const baseline = audioBridge(await recurrentEngine(await bytes('separator')));
const simd = await bytes('console');

function wholeFile(samples, ratio, frames) {
  const result = new Float32Array(frames);
  for (const { start, length, offset, count } of chunks(samples.length, ratio)) {
    const data = samples.subarray(start, start + length);
    result.set(baseline.convert([data], ratio, start, offset, count)[0], offset);
  }
  return result;
}

function streaming(samples, from, to, frames, accelerator) {
  const blocks = [];
  for (let i = 0; i < samples.length; i += SLAB) blocks.push([samples.subarray(i, i + SLAB)]);
  const reader = new Readers(2048).get({ blocks, length: samples.length, filter: makeFilter(from, to, accelerator) });
  const result = new Float32Array(frames);
  for (let j = 0; j < frames; ) {
    const count = reader.read(j, Math.min((j % 997) + 127, frames - j));
    result.set(reader.left.subarray(reader.offset, reader.offset + count), j);
    j += count;
  }
  return result;
}

function measure(audio, reference, rate, stop) {
  let signal = 0,
    error = 0,
    raw = 0,
    projection = 0;
  const start = Math.floor(rate * 0.1),
    end = audio.length - start;
  for (let i = start; i < end; i++) {
    const a = reference[i];
    signal += a * a;
    projection += a * audio[i];
    raw += audio[i] * audio[i];
  }
  const gain = projection / signal;
  for (let i = start; i < end; i++) error += (reference[i] * gain - audio[i]) ** 2;
  const db = (x) => 10 * Math.log10(x / signal);
  return { level: db(raw), residual: db(stop ? raw : error) };
}

const rows = [];
for (const [from, to, hz] of [
  [44100, 48000, 997],
  [44100, 48000, 10000],
  [44100, 48000, 18000],
  [44100, 48000, 20000],
  [48000, 44100, 18000],
  [48000, 44100, 23000],
  [96000, 48000, 30000],
  [96000, 48000, 18000],
  [22050, 44100, 5132],
  [47999, 48000, 18000],
  [8000, 96000, 1000],
  [96000, 8000, 7600],
]) {
  const tone = (i, rate) => 0.85 * Math.sin((2 * Math.PI * hz * i) / rate + 0.71);
  const n = to * 2;
  const input = Float32Array.from({ length: from * 2 }, (_, j) => tone(j, from));
  const reference = Float64Array.from({ length: n }, (_, i) => tone(i, to));
  const stop = hz > to / 2;
  const old = measure(wholeFile(input, from / to, n), reference, to, stop);
  const accelerated = streaming(input, from, to, n, simd);
  const portable = streaming(input, from, to, n);
  const current = measure(accelerated, reference, to, stop);
  const scalar = measure(portable, reference, to, stop);
  let maxDifference = 0;
  for (let i = 0; i < n; i++) maxDifference = Math.max(maxDifference, Math.abs(portable[i] - accelerated[i]));
  assert.ok(maxDifference < 1e-6);
  assert.ok(current.residual < -120);
  if (!stop) assert.ok(Math.abs(current.level) < 0.001);
  rows.push({
    from,
    to,
    hz,
    measure: stop ? 'alias' : 'residual',
    'prior dB': old.residual.toFixed(2),
    'stream dB': current.residual.toFixed(2),
    'scalar dB': scalar.residual.toFixed(2),
    'level dB': current.level.toFixed(6),
    'peak difference': maxDifference.toExponential(2),
  });
}
console.table(rows);
