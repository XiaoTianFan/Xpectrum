import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { wasmKernel, javascriptKernel } from './kernel';
import { dereverb, defaultDereverb } from '../processors/envelope';

const rate = 48000;
const wasm = wasmKernel(
  (await WebAssembly.instantiate(await readFile(new URL('./kernel.wasm', import.meta.url)))).instance,
);
const noop = () => {};
const energy = (x: Float32Array, ref: Float32Array) => x.reduce((e, v, i) => e + (v - ref[i]) ** 2, 0);

function bursts() {
  let seed = 4,
    v = 0;
  const rand = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32 - 0.5;
  return Float32Array.from({ length: 4 * rate }, (_, j) => {
    v = 0.94 * v + 0.06 * rand();
    return 0.3 * v * (0.007 + Math.sin((j * 14) / rate) ** 6);
  });
}

test('a common late echo is removed without changing phase between the stereo channels', () => {
  const ref = bursts();
  const x = ref.map((v, i) => v + 0.42 * (ref[i - 4800] ?? 0));
  const {
    planes: [left, right],
    trace,
  } = dereverb([x, x.map((v) => -v)], rate, defaultDereverb, noop, wasm);
  const improvement = 10 * Math.log10(energy(ref, x) / energy(ref, left));
  assert.ok(improvement > 6, improvement + ' dB');
  assert.ok(left.every((v, i) => v === -right[i]));
  assert.ok(Math.max(...trace.values) <= defaultDereverb.reduction + 0.001);
  assert.ok(
    energy(ref, dereverb([ref], rate, defaultDereverb, noop, wasm).planes[0]) <
      0.0025 * ref.reduce((n, v) => n + v * v, 0),
  );
});

test('the room model rejects a predictable dry note even over a long passage', () => {
  const x = Float32Array.from({ length: rate * 10 }, (_, j) => 0.2 * Math.sin((j * 2 * Math.PI * 431.1) / rate));
  const {
    planes: [y],
  } = dereverb([x], rate, defaultDereverb, noop, wasm);
  assert.ok(energy(x.subarray(rate, 9 * rate), y.subarray(rate, 9 * rate)) < 1e-6);
});

test('the SIMD room fit and portable solver agree with unaligned lengths and channel silence', () => {
  const ref = bursts().subarray(0, rate * 3 + 1733);
  const x = ref.map((v, i) => v + 0.38 * (ref[i - 4096] ?? 0) + 0.2 * (ref[i - 5881] ?? 0));
  const silent = new Float32Array(x.length);
  const run = (kernel: ReturnType<typeof wasmKernel>) =>
    dereverb([x, silent], rate, defaultDereverb, noop, kernel).planes;
  const [a, b] = run(wasm);
  const [c, d] = run(javascriptKernel());
  assert.ok(energy(a, c) < 1e-9 * energy(ref, x));
  assert.deepEqual(b, silent);
  assert.deepEqual(d, silent);
});
