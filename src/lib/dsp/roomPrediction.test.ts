import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { wasmKernel, javascriptKernel } from './kernel';
import { Measurements } from '../processors/measurements';
import { learnRoom } from '../processors/roomProfile';
import { cancelReflection, mixReflection } from '../processors/reflection';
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
  assert.ok(improvement > 10, improvement + ' dB');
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

function echo(x: Float32Array, delay: number, amount = 0.4) {
  const d = Math.floor(delay),
    f = delay - d;
  return x.map((v, i) => v + amount * ((1 - f) * (x[i - d] ?? 0) + f * (x[i - d - 1] ?? 0)));
}

test('in-place correction of fractional echoes matches a two-buffer render at native rates', () => {
  for (const hz of [8000, 16000, 44100, 96000]) {
    const ref = bursts();
    const dry = Float32Array.from({ length: hz * 3 + 151 }, (_, n) => ref[Math.floor((n * rate) / hz)]);
    const x = echo(dry, hz * 0.104697);
    const original = x.slice();
    const direct = cancelReflection([x], hz, defaultDereverb, wasm, noop);
    assert.ok(direct, hz + ' Hz');
    const expected = dereverb(direct, hz, defaultDereverb, noop, wasm);
    mixReflection([x], expected.planes, defaultDereverb.reduction, expected.trace.step, expected.trace.values, noop);
    let prior = 0;
    const out = dereverb(
      [x],
      hz,
      defaultDereverb,
      (p) => {
        assert.ok(p >= prior && p <= 1);
        prior = p;
      },
      wasm,
    );
    assert.equal(prior, 1);
    assert.equal(energy(x, original), 0);
    assert.equal(energy(out.planes[0], expected.planes[0]), 0);
    assert.deepEqual(out.trace.values, expected.trace.values);
    const improvement = 10 * Math.log10(energy(dry, x) / energy(dry, out.planes[0]));
    assert.ok(improvement > 8, hz + ' Hz, ' + improvement + ' dB');
  }
});

test('one-sided, inconsistent, protected and nonstationary reflections do not trigger a common inverse', () => {
  const ref = bursts(),
    wet = echo(ref, 4933);
  const entered = wet.slice();
  entered.set(ref.subarray(0, 2 * rate));
  const rhythm = Float32Array.from({ length: ref.length }, (_, j) => ref[j % 4903]);
  const run = (...channels: Float32Array[]) => cancelReflection(channels, rate, defaultDereverb, wasm, noop);
  assert.ok(run(wet, wet));
  assert.ok(!run(wet, ref), 'wet, ref');
  assert.ok(!run(wet, echo(ref, 4993)), 'wet, echo(ref, 4993)');
  assert.ok(!run(echo(ref, 901)), 'echo(ref, 901)');
  assert.ok(!run(entered), 'an echo that only starts in the second half');
  assert.ok(!run(rhythm), 'rhythm');
  assert.ok(!run(ref), 'ref');
});

test('the correction honours its attenuation limit, partial last hop, and individual silent passages', () => {
  const dry = [bursts().slice(0, 3 * rate + 76), bursts().slice(0, 3 * rate + 76)];
  dry[1].fill(0, rate, rate * 2);
  const wet = dry.map((x) => echo(x, 4876));
  wet[1].fill(0, rate, rate * 2);
  const opt = { ...defaultDereverb, reduction: 5 };
  const { planes, trace } = dereverb(wet, rate, opt, noop, wasm);
  assert.ok(cancelReflection(wet, rate, opt, wasm, noop));
  const floor = 10 ** (-opt.reduction / 10);
  for (let t = 0; t < trace.values.length; t++) {
    const a = t * trace.step,
      b = a + trace.step;
    assert.ok(trace.values[t] <= opt.reduction + 0.0001);
    for (let c = 0; c < 2; c++) {
      const e = (x: Float32Array) => x.subarray(a, b).reduce((s, v) => s + v * v, 0);
      const before = e(wet[c]),
        after = e(planes[c]);
      if (!before) assert.equal(after, 0);
      else assert.ok(after >= before * (floor - 0.00001));
    }
  }
});

test('low-rate music rejects one-hop direct-sound leakage and protects dry transients', () => {
  for (const hz of [8000, 16000, 22050]) {
    let seed = 121;
    const note = Float32Array.from({ length: 4 * hz }, (_, j) => {
      const t = j / hz,
        cycle = Math.sin((218 + 0.3 * t) * 2 * Math.PI * t);
      const breath = (seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5;
      return 0.17 * (cycle + 0.04 * cycle ** 3 + 0.5 * breath) * (0.16 + Math.sin(t * 15) ** 6);
    });
    const {
      planes: [y],
    } = dereverb([note], hz, defaultDereverb, noop, wasm);
    const snr = 10 * Math.log10(note.reduce((e, v) => e + v * v, 0) / energy(note, y));
    assert.ok(snr > 25, hz + ' Hz, ' + snr + ' dB');
  }
});

test('reusing the learned filter is sample-identical after changing depth, smoothing, sensitivity, early time or source', () => {
  const dry = bursts();
  const memo = new Measurements();
  for (const [id, source] of [dry, echo(dry, 4800)].entries()) {
    const cache = memo.forSource(id + 1, 'dereverb');
    const room = learnRoom([source], rate, wasm);
    for (const [index, patch] of [
      {},
      { reduction: 4, smoothing: 6 },
      { reduction: 18, smoothing: 97 },
      { sensitivity: 88 },
      { early: 120, mode: 'adjusted' as const },
      { early: 40, decay: 250, mode: 'manual' as const },
      {},
    ].entries()) {
      const opt = { ...defaultDereverb, ...patch };
      const cold = dereverb([source.slice()], rate, opt, noop, wasm, room);
      const updates: number[] = [];
      const hot = dereverb([source.slice()], rate, opt, (p) => updates.push(p), wasm, room, cache);
      assert.equal(energy(hot.planes[0], cold.planes[0]), 0);
      assert.deepEqual(hot.trace, cold.trace);
      assert.deepEqual(hot.roomEvidence, cold.roomEvidence);
      assert.ok(updates.every((v, j) => !j || v >= updates[j - 1]));
      if (index <= 2) {
        assert.equal(
          updates.some((v) => v > 0.09 && v < 0.42),
          index === 0,
          'only the first render fits',
        );
        if (id) assert.ok(Math.abs(hot.roomEvidence.tap.ms - 100) < 0.1);
      }
    }
  }
});
