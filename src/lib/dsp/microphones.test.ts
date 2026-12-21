import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { simdConvolution } from '../processors/convolution';
import { simdOversampler } from '../processors/oversample';
import { defaultMic, neutral, type Microphone } from '../listening/hardware';
import { micFor, micFamilies, microphones } from '../listening/micProfiles';
import { placement, micPath, micPreset, micSource, polarPower, swapMics } from '../listening/microphones';
import { logAxis } from '../listening/response';
import { emulate } from '../listening/acoustics';
import { fft } from '../fft';

const wasm = (name: string) =>
  new WebAssembly.Instance(new WebAssembly.Module(readFileSync(new URL('./' + name + '.wasm', import.meta.url))));
const engines = { convolution: simdConvolution(wasm('convolution')), oversampler: simdOversampler(wasm('oversample')) };
function run(v: Microphone, rate: number, channels: Float32Array[]) {
  const out = channels.map((x) => x.slice());
  return { ...emulate(out, rate, v, micPath(v), engines, () => {}), out };
}
const db = (gain: number) => 20 * Math.log10(gain);
test('the mic library supplies usable curves for every family and each can act as the source', () => {
  assert.equal(new Set(microphones.map((p) => p.name)).size, microphones.length);
  assert.deepEqual(micPreset(defaultMic.model), defaultMic);
  for (const [family] of micFamilies) assert.ok(microphones.some((m) => m.family === family));
  const signal = Float32Array.from({ length: 4207 }, (_, j) => 0.1 * Math.sin(0.18 * j) + 0.22 * Math.cos(0.79 * j));
  const axes = logAxis(48000, 127);
  for (const [i, m] of microphones.entries()) {
    const preset = micPreset(m.name);
    const all = i % 2 ? [signal, signal.map((x) => -0.3 * x)] : [signal];
    const { out } = run(preset, 16000, all);
    assert.equal(out.length, all.length);
    for (const channel of out) {
      assert.equal(channel.length, signal.length);
      assert.ok(channel.every(Number.isFinite) && channel.some((x) => x > 0.001), m.name);
    }
    const same = micSource(m.name, preset);
    assert.deepEqual(run(same, 16000, all).out, all);
    assert.deepEqual(run({ ...preset, amount: 0 }, 16000, all).out, all);
    assert.ok(Math.abs(m.tone(1000)) < 0.2, m.name);
    const distant = micPath({
      ...micSource(m.name, micPreset(neutral)),
      sourceDistance: 200,
      sourceAngle: 90,
      recovery: 5,
    });
    for (const f of axes) {
      const y = distant.tone(f);
      assert.ok(Number.isFinite(y) && y <= 5 && y >= -84, m.name + ' ' + f + ' ' + y);
    }
  }
});
test('gradient model follows the measured 20 cm bass change and rejects proximity on omnis', () => {
  const m = micFor('Neu M-49 V');
  const near = placement(m, 20, 0);
  assert.ok(near(100) > 3.9 && near(100) < 4.6);
  assert.ok(near(80) > near(100) && near(100) > near(250) && near(1000) < 0.15);
  assert.equal(placement(m, m.cm, 0)(100), 0);
  assert.ok(placement(m, 3, 0)(20) <= 15);
  for (const m of microphones.filter((m) => m.pattern === 'Omni')) {
    for (const f of [20, 100, 1000, 11000])
      for (const angle of [0, 30, 75]) {
        assert.equal(placement(m, 4, angle)(f), placement(m, 150, angle)(f));
      }
  }
  const broadcast = placement(micFor('E-Voice RE-20'), 10, 0);
  assert.ok(broadcast(100) < 0.6);
  assert.ok(placement(micFor('Roy R-121'), 12, 0)(100) > placement(m, 12, 0)(100));
});
test('off-axis pickup follows polar nulls, capsule aperture and shotgun interference', () => {
  for (const m of microphones) {
    for (const f of [80, 1500, 7700, 16000]) {
      assert.deepEqual(polarPower(m, 0, f), { axis: 1, loss: 1 });
    }
  }
  const cardioid = micFor('Neu U-87 Ai'),
    ribbon = micFor('Roy R-121');
  assert.ok(placement(cardioid, 100, 90)(1000) < -5.9);
  assert.ok(placement(cardioid, 100, 65)(11000) < placement(cardioid, 100, 65)(1000) - 3);
  assert.ok(placement(ribbon, 100, 90)(1000) < -32);
  assert.ok(placement(micFor('Senn MKH-416'), 100, 60)(8000) < -14);
  assert.equal(polarPower(ribbon, 180, 1000).axis, 1);
});
test('source and target swap together with placement, preserve source when switching families and handle nulls safely', () => {
  const v = {
    ...micSource('Neu KM-184', micPreset('Tele U-47')),
    sourceDistance: 18,
    distance: 52,
    sourceAngle: 5,
    angle: 12,
  };
  assert.deepEqual(swapMics(swapMics(v)), v);
  const other = micPreset('Shur SM-57', v);
  assert.equal(other.source, v.source);
  assert.equal(other.sourceDistance, 18);
  assert.equal(other.sourceAngle, 5);
  assert.equal(other.distance, micFor(other.model).cm);
  assert.equal(other.angle, 0);
  const same = { ...v, source: v.model };
  assert.equal(micPath(same).nonlinear, undefined);
  assert.ok(micPath(same).tone(80) < -2);
  const forward = micPath(v),
    reverse = micPath(swapMics(v));
  assert.ok(Math.abs(forward.tone(1000) + reverse.tone(1000)) < 1e-7);
  const dry = micPath({ ...v, source: neutral, amount: 50 });
  assert.equal(dry.tone(1000), dry.target(1000) / 2);
  const bounded = micPath({ ...v, source: 'Shur 520-DX', recovery: 0, model: neutral });
  assert.equal(bounded.tone(20000), 0);
});
test('printed transfer follows the graph after source compensation at several sample rates', () => {
  const v = {
    ...micSource('Shur SM-58', micPreset('Neu M-49 V')),
    sourceDistance: 12,
    sourceAngle: 21,
    distance: 45,
    angle: 15,
    character: 0,
  };
  const f = micPath(v).tone;
  for (const rate of [8000, 44100, 48000, 96000, 192000]) {
    const x = new Float32Array(65536);
    x[0] = 1;
    const {
      out: [y],
    } = run(v, rate, [x]);
    const r = Float64Array.from(y),
      i = new Float64Array(y.length);
    fft(r, i);
    for (const hz of logAxis(rate, 260, 30)) {
      const j = Math.round((hz * r.length) / rate);
      const error = db(Math.hypot(r[j], i[j])) - f((j * rate) / r.length);
      assert.ok(Math.abs(error) < 0.28, rate + ' Hz at ' + hz + ' missed by ' + error + ' dB');
    }
  }
});
test('the electronics stage adds level-dependent harmonics with little foldback, tracks gain and leaves silence alone', () => {
  const n = 65536,
    rate = 48000,
    k = 10943;
  const signal = Float32Array.from({ length: n * 2 }, (_, i) => 0.5 * Math.sin((2 * Math.PI * i * k) / n));
  const v = { ...micPreset('Tele ELA-M 251 E'), drive: 10 };
  const {
    out: [y],
    hardware,
    trace,
  } = run(v, rate, [signal]);
  const real = Float64Array.from(y.subarray(n)),
    imag = new Float64Array(n);
  fft(real, imag);
  const gain = (idx: number) => db(Math.hypot(real[idx % n], imag[idx % n]) / (n / 2));
  assert.ok(hardware.reduction > 0.1 && trace?.values.some((x) => x > 0.1));
  assert.ok(gain(2 * k) > -48);
  assert.ok(gain(4 * k) < -85, gain(4 * k).toString());
  const clean = run({ ...v, character: 0 }, rate, [signal]);
  assert.equal(clean.hardware.reduction, 0);
  assert.ok(!clean.trace);
  const silence = new Float32Array(34001);
  assert.deepEqual(run(v, rate, [silence]).out, [silence]);
});
