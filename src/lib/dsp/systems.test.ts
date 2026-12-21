import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { simdConvolution } from '../processors/convolution';
import { simdOversampler, portableOversampler } from '../processors/oversample';
import { neutral, defaultSystems, type Systems } from '../listening/hardware';
import { systemPreset, systemPath, systems, families, systemFor } from '../listening/systems';
import { earGains, roomField, toneStage } from '../listening/stage';
import { flutter, muLaw, telephone } from '../listening/transport';
import { emulate } from '../listening/acoustics';
import { character } from '../listening/character';
import { flatResponse } from '../listening/response';
import { ears } from '../listening/ears';

const wasm = (name: string) => new WebAssembly.Module(readFileSync(new URL('./' + name + '.wasm', import.meta.url)));
const fast = {
  convolution: simdConvolution(new WebAssembly.Instance(wasm('convolution'))),
  oversampler: simdOversampler(new WebAssembly.Instance(wasm('oversample'))),
  converter: wasm('delivery'),
};
const noop = () => {};
function run(x: Float32Array[], rate: number, v: Systems) {
  const output = x.map((p) => p.slice());
  const report = emulate(output, rate, v, systemPath(v), fast, noop);
  return { ...report, output };
}
const tone = (f: number, n: number, sr = 48000) =>
  Float32Array.from({ length: n }, (_, j) => 0.25 * Math.sin((j * f * 2 * Math.PI) / sr));
const power = (x: Float32Array) => x.reduce((sum, v) => sum + v * v, 0) / x.length;
const peakAt = (x: Float32Array) => x.reduce((best, v, i) => (Math.abs(v) > Math.abs(x[best]) ? i : best), 0);

test('all measured and modeled devices render finite audio, with true neutral bypass and no channel or length changes', () => {
  assert.equal(new Set(systems.map((p) => p.name)).size, systems.length);
  for (const [family] of families) assert.ok(systems.some((p) => p.family === family));
  assert.deepEqual(systemPreset(defaultSystems.model), defaultSystems);
  const x = tone(600, 5019, 16000);
  for (const [i, s] of systems.entries()) {
    const v = systemPreset(s.name),
      p = i % 2 ? [x] : [x, x.map((y) => y * -0.2)];
    const { output } = run(p, 16000, v);
    assert.equal(output.length, p.length);
    assert.ok(
      output.every((y) => y.length === x.length && y.every(Number.isFinite)),
      s.name,
    );
    assert.ok(power(output[0]) > 1e-8, s.name);
    assert.deepEqual(run(p, 16000, { ...v, amount: 0 }).output, p);
    if (!s.room && s.width === undefined) assert.deepEqual(run(p, 16000, { ...v, monitor: v.model }).output, p);
  }
});

test('two-channel speaker matrix mirrors correctly, reproduces measured delay and keeps coherent bass level', () => {
  for (const sr of [8000, 44100, 48000, 96000]) {
    for (const angle of [5, 10, 30, 45, 60] as const) {
      const stage = { angle, width: 1, binaural: 1 };
      const lag = earGains(stage).delay * sr;
      assert.ok(Math.abs(lag - ears[angle].us * 0.000001 * sr) < 1e-10);
      const a = [new Float32Array(sr / 4), new Float32Array(sr / 4)];
      a[0][421] = 1;
      toneStage(a, sr, flatResponse, fast.convolution, stage);
      assert.equal(peakAt(a[0]), 421);
      assert.ok(Math.abs(peakAt(a[1]) - 421 - lag) < 1);
      const dc = a.reduce((s, x) => x.reduce((y, v) => y + v, s), 0);
      assert.ok(Math.abs(dc - 1) < 0.004, 'dc ' + dc);
      if (sr === 48000) {
        const b = [new Float32Array(sr / 4), new Float32Array(sr / 4)];
        b[1][421] = 1;
        toneStage(b, sr, flatResponse, fast.convolution, stage);
        assert.deepEqual(a, b.reverse());
      }
    }
  }
});

test('G.711 µ-law reconstruction vectors, telephone bandwidth, polarity and exact silence', () => {
  for (const [sample, reference] of [
    [0, 0],
    [3, 0],
    [5, 8],
    [128, 132],
    [1024, 1052],
    [4096, 4092],
    [32767, 32124],
    [90000, 32124],
  ]) {
    const actual = 32768 * muLaw(sample / 32768);
    assert.equal(actual, reference);
    assert.ok(muLaw(-sample / 32768) === -muLaw(sample / 32768));
  }
  const x = [tone(1100, 96000), tone(8200, 96000)];
  telephone(x, 48000, 1, fast.converter);
  assert.ok(power(x[0]) > 0.029);
  assert.ok(power(x[1].subarray(1500, 92000)) < 1e-9);
  const mono = systemPreset('Wired telephone');
  const dry = tone(840, 11139);
  const {
    output: [a, b],
  } = run([dry, new Float32Array(dry.length)], 48000, mono);
  assert.deepEqual(a, b);
  assert.ok(a.some(Boolean));
  const opposite = run([dry, dry.map((z) => -z)], 48000, mono);
  assert.ok(opposite.output.every((p) => p.every((v) => v === 0)));
});

test('room responses are deterministic, start after the physical predelay and decay stably', () => {
  const rate = 16000;
  for (const model of ['City hatchback', 'Gene 8030-C', 'Concert hall', 'Station PA']) {
    const p = systemFor(model).room;
    const x = [new Float32Array(3 * rate), new Float32Array(3 * rate)];
    x[0][0] = 1;
    x[1][0] = 0.4;
    const z = x.map((v) => v.slice());
    roomField(x, rate, p, noop);
    roomField(z, rate, p, noop);
    assert.deepEqual(x, z);
    const first = x[0].findIndex((v, i) => i > 0 && v !== 0);
    assert.equal(first, Math.round((rate * p.preDelay) / 1000));
    assert.ok(x[0].subarray(1).every((v) => Math.abs(v) < 0.4));
    assert.ok(power(x[0].subarray(rate * 2)) < 1e-9);
    // A Schroeder energy-decay curve on the diffuse field gives the
    // correct order of decay even though its high bands fade sooner.
    let sum = 0;
    const decay = new Float64Array(x[0].length);
    for (let j = decay.length - 1; j > 0; j--) {
      sum += x[0][j] ** 2 + x[1][j] ** 2;
      decay[j] = sum;
    }
    const at = (d: number) => decay.findIndex((v, j) => j > 0 && v < sum * 10 ** (d / 10)) / rate;
    const t30 = 2 * (at(-35) - at(-5));
    assert.ok(t30 > 0.55 * p.decay && t30 < 1.2 * p.decay, 'decay ' + model + ' ' + t30);
  }
});

test('capstan trajectory retains stereo coherence, endpoints, pitch modulation and repeatability', () => {
  const x = tone(830, 124627);
  const y = x.slice(),
    z = x.slice(),
    r = x.map((v) => -v);
  flutter([y, r], 48000, 1.5);
  flutter([z], 48000, 1.5);
  assert.deepEqual(y, z);
  assert.ok(y.every((v, i) => v === -r[i] && Math.abs(v) < 0.251));
  assert.ok(y.every((v, i) => i === 0 || Math.abs(y[i - 1] - v) < 0.032));
  assert.ok(Math.abs(y.at(-1) - x.at(-1)) < 1e-6);
  assert.ok(power(y.map((v, i) => v - x[i])) > 0.02);
});

test('dynamic protection and nonlinear residuals agree with portable filters at chunk seams', () => {
  const y = tone(450, 118701).map((v, i) => v * 2 + Math.sin(i * 0.123) * 0.35);
  for (const name of ['i-Fone 15 Pro Max', 'Talking toy', 'Worn cassette', 'Station PA']) {
    const v = systemPreset(name);
    const model = systemPath(v).nonlinear;
    const a = [y.slice()],
      b = [y.slice()];
    const { trace, reduction } = character(a, 48000, model, v, fast.oversampler);
    character(b, 48000, model, v, portableOversampler());
    assert.ok(reduction > 0 && trace.values.some((q) => q > 0));
    for (let i = 0; i < y.length; i++) assert.ok(Math.abs(a[0][i] - b[0][i]) < 3e-6, name + ' sample ' + i);
    assert.ok(a[0].slice(65530, 65542).every((v, j) => Math.abs(v - a[0][65529 + j]) < 0.08));
  }
});

test('loudness compensation uses the processed result, honors output trim, and keeps float overs', () => {
  const x = [tone(955, 58000), tone(1445, 58000)];
  const v = { ...systemPreset('Galax S-23 Ultra'), match: true, monitor: neutral, trim: 1 };
  const { hardware } = run(x, 48000, v);
  assert.ok(Math.abs(hardware.output - hardware.input - 1) < 0.03);
  const over = run(x, 48000, { ...v, amount: 0, trim: 12 });
  assert.ok(over.output[0].some((v) => Math.abs(v) > 0.99));
  const loud = run([x[0].map((v) => v * 1.9)], 48000, { ...v, amount: 0, trim: 12 });
  assert.ok(loud.output[0].some((v) => v > 1));
  const short = [Float32Array.of(0.25)];
  const unchanged = run(short, 44100, { ...v, amount: 0, trim: 0 });
  assert.deepEqual(unchanged.output, short);
  assert.equal(unchanged.hardware.gain, 0);
});
