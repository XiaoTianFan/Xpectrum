import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { rotate } from '../processors/levelPhase';
import { portableConvolution, simdConvolution } from '../processors/convolution';
import { coefficients, defaultEQ, equalize, magnitude, type EQ } from '../processors/eq';

const wasm = await readFile(new URL('./convolution.wasm', import.meta.url));
const plan = simdConvolution((await WebAssembly.instantiate(wasm)).instance);
const rate = 48000;

test('the double-precision FFT filters two independent channels for both impulse symmetries', () => {
  for (const odd of [false, true])
    for (const n of [4, 8, 256, 4096, 65536]) {
      const taps = new Float64Array(n);
      taps[1] = 0.25;
      taps[n - 1] = odd ? -0.25 : 0.25;
      const a = plan(taps, odd),
        b = portableConvolution(taps, odd);
      for (const f of [a, b]) {
        for (let j = 0; j < n; j++) {
          f.re[j] = Math.cos(0.37 * j);
          f.im[j] = Math.sin(1.7 * j);
        }
        f.run();
      }
      assert.ok(a.re.every((v, j) => Math.abs(v - b.re[j]) < 1e-10));
      assert.ok(a.im.every((v, j) => Math.abs(v - b.im[j]) < 1e-10));
    }
});

test('narrow bass boosts and off-grid notches follow the requested linear-phase response without interchannel leakage', () => {
  const center = 5 * rate + 7;
  for (const [hz, gain] of [
    [20, 18],
    [35, -18],
    [60, 0],
  ]) {
    const eq: EQ = {
      kind: 'eq',
      phase: 'linear',
      amount: 100,
      bands: [{ type: gain ? 'bell' : 'notch', hz, gain, q: 16, enabled: true }],
    };
    const x = new Float32Array(2 * center + 1),
      z = x.slice();
    x[center] = 1;
    equalize([x, z], rate, eq, plan);
    const filters = coefficients(eq, rate);
    for (const f of [0, hz, hz * 1.02, 1000]) {
      let actual = x[center];
      for (let i = 1; i <= center; i++)
        actual += (x[center - i] + x[center + i]) * Math.cos((2 * Math.PI * f * i) / rate);
      const target = magnitude(filters, f, rate);
      assert.ok(
        Math.abs(actual - target) < (f === hz ? 1e-5 : target * 0.002 + 1e-5),
        [hz, f, actual, target].join(' '),
      );
    }
    assert.ok(z.every((v) => v === 0));
    assert.ok(x.every((v, j) => Math.abs(v - x[x.length - 1 - j]) < 1e-7));
  }
});

test('linear EQ isolates each pair and preserves the last unpaired channel and filter tails', () => {
  const dry = Array.from({ length: 5 }, (_, c) => {
    const x = new Float32Array(65771);
    if (c !== 1 && c !== 2) x[32767 + c] = 0.71 - c / 9;
    return x;
  });
  for (const hz of [20, 4000]) {
    const eq: EQ = {
      kind: 'eq',
      phase: 'linear',
      amount: 100,
      bands: [{ type: 'bell', hz, gain: 14, q: 12, enabled: true }],
    };
    const mixed = dry.map((x) => x.slice());
    equalize(mixed, rate, eq, plan);
    for (const [c, x] of mixed.entries()) {
      if (c === 1 || c === 2) assert.deepEqual(x, dry[c]);
      else {
        const reference = dry[c].slice();
        equalize([reference], rate, eq, plan);
        assert.ok(Math.abs(x[32773]) > 1e-7);
        assert.ok(x.every((v, i) => Math.abs(v - reference[i]) < 1e-8));
      }
    }
  }
});

test('dual-rate EQ preserves file edges, partial blocks and short clips on the portable path', () => {
  const eq: EQ = {
    kind: 'eq',
    phase: 'linear',
    amount: 87,
    bands: [{ type: 'bell', hz: 42, gain: 12, q: 16, enabled: true }],
  };
  for (const n of [1, 179, 32768, 65551]) {
    const x = Float32Array.from({ length: n }, (_, j) => 0.06 * Math.sin(0.0053 * j) + 0.3 * Math.cos(0.23 * j));
    const a = x.slice(),
      b = x.slice();
    equalize([a], rate, eq, plan);
    equalize([b], rate, eq);
    assert.ok(a.every((v, i) => Math.abs(v - b[i]) < 1e-6));
  }
});

test('rapid treble changes retain the live bass filter state and respect the newest command', async () => {
  const script = await readFile(new URL('../../../public/xpectrum-audio-worklet.js', import.meta.url), 'utf8');
  const port = { onmessage: null, postMessage() {} };
  let player;
  runInNewContext(script, {
    sampleRate: rate,
    AudioWorkletProcessor: class {
      port = port;
    },
    registerProcessor: (_, ctor) => {
      player = new ctor();
    },
  });
  const input = Float32Array.from({ length: rate }, (_, i) => 0.05 * Math.sin((2 * Math.PI * 65 * i) / rate));
  const eq: EQ = { ...defaultEQ(rate), bands: [{ type: 'bell', hz: 65, gain: 15, q: 10, enabled: true }] };
  const original = coefficients(eq, rate);
  const expected = input.slice();
  equalize([expected], rate, eq);
  const send = (data) => port.onmessage({ data });
  send({ type: 'load', channels: [input], length: input.length });
  send({ type: 'play', eq: original, session: 1 });
  let error = 0;
  const out = [new Float32Array(128), new Float32Array(128)];
  for (let j = 0; j < 300; j++) {
    if (j >= 120 && j < 280) {
      const treble = { type: 'highShelf' as const, hz: 10000, gain: j % 3 ? 1 : -1, q: 0.71, enabled: true };
      send({ type: 'eq', session: 1, eq: coefficients({ ...eq, bands: [...eq.bands, treble] }, rate) });
    }
    if (j === 280) send({ type: 'eq', session: 1, eq: original });
    player.process([], [out]);
    for (let i = 0; i < 128; i++) error = Math.max(error, Math.abs(out[0][i] - expected[128 * j + i]));
  }
  assert.ok(error < 0.001, 'max error ' + error);
  assert.deepEqual(out[0], expected.slice(299 * 128, 300 * 128));
});

test('Phase rotates a 20 Hz analytic pair through both file edges and retains DC', () => {
  for (const fs of [44100, 48000, 96000]) {
    const a = Float32Array.from({ length: fs }, (_, i) => Math.sin((40 * Math.PI * i) / fs) + 0.125);
    const b = Float32Array.from(a, (_, i) => Math.cos((40 * Math.PI * i) / fs));
    const { planes } = rotate(
      [a.slice(), b.slice()],
      fs,
      { kind: 'phase', linked: true, auto: false, angles: [90] },
      () => {},
      plan,
    );
    for (let i = 0; i < fs; i++) {
      assert.ok(Math.abs(planes[0][i] - b[i] - 0.125) < 5e-6);
      assert.ok(Math.abs(planes[1][i] + a[i] - 0.125) < 5e-6);
    }
  }
});

test('Phase respects transient energy, linked cancellation, DC and the automatic peak guard', () => {
  const x = Float32Array.from({ length: rate }, (_, i) => {
    const t = i / rate;
    return Math.exp(-65 * t) * Math.sin(2 * Math.PI * t * (100 - 170 * t));
  });
  const options = { kind: 'phase' as const, auto: true, linked: true, angles: [0] };
  const {
    planes: [y, z],
    angles,
  } = rotate([x.slice(), x.map((v) => -0.5 * v)], rate, options, () => {}, plan);
  assert.ok(Math.abs(angles[0]) > 30);
  assert.ok(y.every((v, i) => v * -0.5 === z[i]));
  const energy = (a: Float32Array) => a.reduce((s, v) => s + v * v, 0);
  assert.ok(Math.abs(10 * Math.log10(energy(y) / energy(x))) < 0.02);
  assert.ok(Math.abs(y.reduce((s, v, i) => s + v - x[i], 0) / rate) < 1e-8);
  const peak = (a: Float32Array) => a.reduce((s, v) => Math.max(s, Math.abs(v)), 0);
  assert.ok(peak(y) <= peak(x) * 10 ** (0.1 / 20));
  assert.deepEqual(
    rotate([x.slice(), x.map((v) => -0.5 * v)], rate, { ...options, auto: false, angles }, () => {}, plan).planes,
    [y, z],
  );
});

test('Zero, constant and absent front channels survive the linked source-channel phase path', () => {
  const zero = new Float32Array(12000);
  const signal = zero.map((_, i) => 0.3 * Math.cos((i * Math.PI) / 24) + 0.2 * Math.cos((i * Math.PI) / 12));
  const src = [zero, zero, signal, zero.map(() => 20), zero, zero];
  const options = { kind: 'phase' as const, auto: true, linked: true, angles: [0] };
  const run = (auto: boolean, angles: number[]) =>
    rotate(
      src.map((x) => x.slice()),
      rate,
      { ...options, auto, angles },
      () => {},
      plan,
    );
  const result = run(true, [0]);
  assert.ok(Math.abs(result.angles[0]) > 80);
  assert.equal(result.angles[3], 0);
  assert.deepEqual(result.planes[0], result.planes[1]);
  assert.deepEqual(run(false, result.angles).planes, result.planes);
  const dc = zero.map(() => 0.33);
  assert.deepEqual(rotate([dc.slice(), zero.slice()], rate, options, () => {}, plan).planes, [dc, zero]);
});

test('causal plans retain non-symmetric phase on both channels and can be interleaved with EQ plans', () => {
  for(const n of [4,8,2048,16384,64]){
    for(const mode of ['causal', false, true, 'causal'] as const){
      const ir=Float64Array.from({length:n},(_,j)=>Math.exp(-j/10)*Math.cos(j*.5));
      const simd=plan(ir,mode);
      const slow=portableConvolution(ir.slice(),mode);
      for(const {re,im,run} of [simd,slow]){
        re.fill(0);
        im.fill(0);
        re[0]=1;
        im[3]=-.3;
        run();
      }
      assert.ok(simd.re.every((x,j)=>Math.abs(x-slow.re[j])<1e-12));
      assert.ok(simd.im.every((x,j)=>Math.abs(x-slow.im[j])<1e-12));
      if(mode==='causal'){
        assert.ok(simd.re.every((x,j)=>Math.abs(x-ir[j])<1e-12));
        assert.ok(simd.im.every((x,j)=>Math.abs(x+.3*ir[(n+j-3)%n])<1e-12));
      }
    }
  }
});
