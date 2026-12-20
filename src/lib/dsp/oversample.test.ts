import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { portableOversampler, simdOversampler, residual } from '../processors/oversample';
import { simdDetector } from '../processors/trueCeiling';
import { clip } from '../processors/clipper';
import { colorize, defaultColoration } from '../processors/coloration';

const wasm = await readFile(new URL('./oversample.wasm', import.meta.url));
const engine = simdOversampler((await WebAssembly.instantiate(wasm)).instance);
const rate = 48000;

test('polyphase SIMD agrees with portable processing at partial blocks and every extra Wavefold depth', () => {
  const js = portableOversampler();
  for (const n of [1, 15, 36, 4096, 8317]) {
    const x = Float32Array.from({ length: n }, (_, i) => 1.12 * Math.cos(i * i * 0.6));
    for (const depth of [0, 1, 2, 3, 4]) {
      const gain = 10 ** ((12 + depth * 6) / 20);
      const shape = (v: number) => (1 - 1 / gain) * (Math.sin(v * gain) / Math.sqrt(gain) - v);
      const a = x.slice(),
        b = x.slice();
      residual(a, engine, shape, {
        depth,
        curve: { style: 'fold', gain, mix: 1 - 1 / gain, trim: 1 / Math.sqrt(gain) },
      });
      residual(b, js, shape, { depth, curve: { style: 'fold', gain, mix: 1 - 1 / gain, trim: 1 / Math.sqrt(gain) } });
      assert.ok(
        a.every((v, i) => Math.abs(v - b[i]) < 8e-6),
        n + ' frames, depth ' + depth,
      );
    }
  }
});

test('arbitrary block shifts preserve the oversampled waveform and constant residuals', () => {
  const x = Float32Array.from({ length: 10014 }, (_, i) => Math.sin(0.127 * i) + Math.cos(i * i * 0.123));
  for (const depth of [0, 1, 4]) {
    const a = x.slice(),
      b = x.slice(91),
      dc = x.slice().fill(0.12345);
    for (const y of [a, b, dc]) residual(y, engine, (v) => Math.tanh(v), { depth });
    assert.ok(a.every((v, i) => i < 192 || Math.abs(v - b[i - 91]) < 1e-6));
    assert.ok(dc.every((v) => Math.abs(v - Math.tanh(0.12345)) < 5e-7));
  }
});

// The test frequencies have no in-band odd harmonics past the fundamental.
// Project onto both quadratures over an integer number of periods, omitting
// file edges. Everything left over is an unwanted component.
function spurious(x: Float32Array, hz: number) {
  let a = 0,
    b = 0,
    total = 0;
  const n = rate * 0.8;
  for (let j = rate / 10; j < rate / 10 + n; j++) {
    const w = (2 * Math.PI * hz * j) / rate;
    total += x[j] * x[j];
    a += Math.cos(w) * x[j];
    b += Math.sin(w) * x[j];
  }
  const carrier = (2 * (a * a + b * b)) / n;
  return 10 * Math.log10(Math.max(1e-16, (total - carrier) / carrier));
}
const detector = simdDetector(
  (await WebAssembly.instantiate(await readFile(new URL('./ceiling.wasm', import.meta.url)))).instance,
);
const hard = { kind: 'clipper', soft: false, knee: 3, oversample: true, ceiling: -6 } as const;

test('oversampled clipping avoids clock beats, folded harmonics and a second hard clamp after filtering', () => {
  for (const truePeak of [false, true])
    for (const hz of [8030, 10025, 12005, 22005, 23035]) {
      const x = Float32Array.from({ length: rate }, (_, i) => 0.97 * Math.sin((2 * Math.PI * hz * i) / rate + 0.1));
      const result = clip([x], rate, { ...hard, truePeak }, detector, undefined, engine);
      assert.ok(x.every((v) => Math.abs(v) <= 10 ** (-6 / 20) + 1e-7));
      assert.ok(result.peak <= -6 + 1e-6);
      assert.ok(spurious(x, hz) < (hz > 23000 ? -56 : -64), String(hz));
    }
});

test('both clipping modes follow a transient independent of filter blocks, detector batches and display bins', () => {
  const source = Float32Array.from({ length: 3000 }, (_, i) => {
    const j = i - 1500;
    return 0.03 * Math.cos(0.82 * j + 0.7) + 1.05 * Math.exp((-j * j) / 1100) * Math.cos(1.65 * j);
  });
  for (const truePeak of [false, true]) {
    let reference: Float32Array | undefined;
    for (const shift of [0, 1, 13, 27, 47, 48, 49, 136, 515]) {
      const x = new Float32Array(source.length + shift);
      x.set(source, shift);
      const y = x.map((v) => -v);
      clip([x, y], rate, { ...hard, truePeak }, detector, undefined, engine);
      const output = x.subarray(shift);
      assert.ok(output.every((v, i) => v === -y[i + shift]));
      assert.ok(output.every((v, i) => Math.abs(i - 1500) < 300 || v === source[i]));
      if (reference) assert.deepEqual(output, reference);
      else reference = output.slice();
    }
    const portable = source.slice();
    clip([portable], rate, { ...hard, truePeak }, detector);
    assert.ok(portable.every((v, i) => Math.abs(v - reference[i]) < 2e-6));
  }
});

test('Wavefold suppresses high-order foldback at moderate and maximum drive', () => {
  const opt = defaultColoration(rate);
  opt.mix = 100;
  opt.saturation.on = false;
  for (const hz of [10025, 14015])
    for (const drive of [24, 36]) {
      const x = Float32Array.from({ length: rate }, (_, i) => 0.72 * Math.sin((2 * Math.PI * hz * i) / rate + 0.1));
      opt.overdrive = { style: 'fold', drive, tone: 18000, on: true };
      colorize([x], rate, opt, () => {}, engine);
      assert.ok(spurious(x, hz) < -65);
    }
});

test('every accelerated coloration curve agrees with the portable path, including silence and quiet tails', () => {
  const x = Float32Array.from({ length: 4371 }, (_, i) => [1e-9, 1e-5, 0.003, 0.22, 1.16][i % 5] * Math.sin(i * 1.78));
  const portable = portableOversampler();
  for (const style of ['tape', 'tube', 'soft', 'diode', 'crunch', 'fold', 'even', 'odd', 'both'] as const) {
    const opt = defaultColoration(rate);
    opt.mix = 100;
    opt.saturation.on = false;
    if (style === 'tape' || style === 'tube' || style === 'soft')
      opt.saturation = { ...opt.saturation, on: true, style, drive: 23 };
    else if (style === 'diode' || style === 'crunch' || style === 'fold')
      opt.overdrive = { ...opt.overdrive, on: true, style, drive: 32 };
    else opt.exciter = { ...opt.exciter, on: true, harmonics: style, amount: 88 };
    const run = (sampler: typeof engine) =>
      colorize([x.slice(), new Float32Array(x.length)], rate, opt, () => {}, sampler);
    const [actual, silence] = run(engine),
      [ref] = run(portable);
    assert.ok(
      silence.every((v) => v === 0),
      style + ' added an offset to digital silence',
    );
    let error = 0,
      power = 0;
    for (let j = 0; j < x.length; j++) {
      error += (ref[j] - actual[j]) ** 2;
      power += ref[j] ** 2;
    }
    assert.ok(error < power * 2e-10, style + ' relative error ' + 10 * Math.log10(error / power));
  }
});

test('high drive suppresses aliases from overdrive and saturation above 12 kHz', () => {
  const hz = 14015;
  for (const style of ['tape', 'soft', 'tube', 'crunch', 'diode'] as const) {
    const opt = defaultColoration(rate);
    opt.mix = 100;
    opt.saturation.on = false;
    if (style === 'crunch' || style === 'diode')
      opt.overdrive = { ...opt.overdrive, on: true, style, tone: 18000, drive: 18 };
    else opt.saturation = { ...opt.saturation, on: true, style, drive: style === 'tape' ? 24 : 18 };
    const x = Float32Array.from({ length: rate }, (_, i) => 0.72 * Math.sin((2 * Math.PI * hz * i) / rate + 0.1));
    colorize([x], rate, opt, () => {}, engine);
    const level = spurious(x, hz);
    assert.ok(level < -63, style + ' unwanted signal ' + level);
  }
});
