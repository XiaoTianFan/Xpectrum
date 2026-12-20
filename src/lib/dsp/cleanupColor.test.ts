import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defaultDewind, dewind } from '../processors/dewind';
import { defaultDereverb, dereverb, shiftFormants } from '../processors/envelope';
import { colorBands, colorize, defaultColoration, neutralColoration } from '../processors/coloration';

const rate = 48000;
const noop = () => {};
const tone = (f: number, t: number) => Math.sin(2 * Math.PI * f * t);
const signal = (sample: (t: number) => number, hz = rate) =>
  Float32Array.from({ length: hz }, (_, i) => sample(i / hz));
function db(x: Float32Array, a: number, b: number) {
  let power = 0;
  for (let i = Math.round(a * x.length); i < Math.round(b * x.length); i++) power += x[i] ** 2;
  return 10 * Math.log10(power / ((b - a) * x.length));
}
function amplitude(x: Float32Array, f: number, hz = rate) {
  let sin = 0,
    cos = 0;
  for (let i = hz / 4; i < (hz * 3) / 4; i++) {
    // Hann window for off-bin frequency checks (unit mean).
    const value = x[i] * (1 - Math.cos(4 * Math.PI * (i / hz - 0.25)));
    sin += value * tone(f, i / hz);
    cos += value * Math.cos((2 * Math.PI * f * i) / hz);
  }
  return (4 * Math.hypot(sin, cos)) / hz;
}
function gust(t: number) {
  let value = 0;
  for (let j = 0; j < 24; j++) value += 0.032 * tone((j + 1) * 6.13, t + ((j * 432) % 19) * 0.01);
  return value;
}

test('De-wind removes sustained gusts in mono and on one capsule while keeping speech highs and a clean channel', () => {
  for (const hz of [16000, 44100, 48000, 96000]) {
    const x = signal((t) => 0.04 * tone(2500, t) + (t > 0.16 && t < 0.84 ? gust(t) : 0), hz);
    const bass = signal((t) => 0.3 * tone(90, t) + 0.075 * tone(2200, t), hz);
    const y = x.slice(),
      z = bass.slice();
    const { trace } = dewind([y, z], hz, defaultDewind, noop);
    assert.ok(db(x, 0.25, 0.75) - db(y, 0.25, 0.75) > 8);
    assert.ok(Math.abs(amplitude(y, 2500, hz) - 0.04) < 0.0001);
    assert.deepEqual(z, bass);
    assert.ok(Math.max(...trace.values) > 12);
    assert.equal(Math.max(...trace.right), 0);
    const mono = x.slice();
    dewind([mono], hz, defaultDewind, noop);
    assert.ok(db(x, 0.25, 0.75) - db(mono, 0.25, 0.75) > 8);
  }
});

test('De-wind also catches a brief microphone blast without treating the whole track as wind', () => {
  const x = signal((t) => 0.02 * tone(1600, t) + (t > 0.32 && t < 0.42 ? 0.45 * tone(41, t) : 0));
  const y = x.slice();
  dewind([y], rate, defaultDewind, noop);
  assert.ok(db(x, 0.32, 0.42) - db(y, 0.32, 0.42) > 5);
  assert.deepEqual(y.slice(0, rate * 0.1), x.slice(0, rate * 0.1));
  assert.deepEqual(y.slice(rate * 0.92), x.slice(rate * 0.92));
});

test('De-reverb tracks diffuse late energy, preserves early attacks and stays linked even on opposite-polarity channels', () => {
  for (const hz of [16000, 44100, 48000, 96000]) {
    let seed = 1721;
    const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
    const x = signal(
      (t) => (t < 0.07 ? 0 : t < 0.1 ? 0.3 * rand() : 0.13 * rand() * 10 ** ((-3 * (t - 0.1)) / 0.8)),
      hz,
    );
    const {
      planes: [y, z],
      trace,
    } = dereverb([x, x.map((v) => -v)], hz, defaultDereverb, noop);
    assert.equal(y.length, x.length);
    assert.ok(Math.abs(db(x, 0.07, 0.1) - db(y, 0.07, 0.1)) < 0.25);
    assert.ok(db(x, 0.15, 0.55) - db(y, 0.15, 0.55) > 3);
    assert.ok(Math.max(...trace.values) > 4);
    assert.ok(y.every((v, i) => Math.abs(v + z[i]) < 1e-6));
    const dry = signal((t) => 0.3 * tone(400, t), hz);
    const clean = dereverb([dry], hz, defaultDereverb, noop).planes[0];
    assert.ok(Math.abs(db(dry, 0.2, 0.8) - db(clean, 0.2, 0.8)) < 0.02);
  }
});

test('De-reverb uses the selected decay, early interval and reduction limit', () => {
  const x = signal((t) => 0.32 * tone(490, t) * (t < 0.3 ? 1 : 0.15 * 10 ** ((-3 * (t - 0.3)) / 1.2)));
  const apply = (settings: Partial<typeof defaultDereverb>) =>
    dereverb([x], rate, { ...defaultDereverb, ...settings }, noop);
  const short = apply({ decay: 180 }),
    long = apply({ decay: 1500 });
  assert.ok(db(short.planes[0], 0.5, 0.65) - db(long.planes[0], 0.5, 0.65) > 4);
  assert.ok(db(apply({ early: 140 }).planes[0], 0.34, 0.39) < db(apply({ early: 15 }).planes[0], 0.34, 0.39));
  assert.ok(Math.max(...apply({ reduction: 5 }).trace.values) <= 5.001);
});

test('Formant moves the resonance of a vowel up and down without moving the fundamental or changing sample count', () => {
  const x = signal((t) => {
    let v = 0;
    for (let k = 1; k <= 28; k++) v += tone(100 * k, t) * (0.002 + 0.08 * Math.exp(-0.5 * ((k - 9) / 2) ** 2));
    return v;
  });
  const center = (y: Float32Array) => {
    const levels = Array.from({ length: 18 }, (_, k) => amplitude(y, (k + 1) * 100));
    return 100 * (1 + levels.indexOf(Math.max(...levels)));
  };
  assert.equal(center(x), 900);
  for (const semitones of [-6, 6]) {
    const [y] = shiftFormants([x], rate, semitones, 100, noop);
    assert.ok(Math.abs(center(y) - 900 * 2 ** (semitones / 12)) < 180);
    assert.equal(y.length, x.length);
    assert.ok(amplitude(y, 100) > 0.0005);
    assert.ok(amplitude(y, 100) > amplitude(y, 100 * 2 ** (semitones / 12)) * 10);
    assert.ok(Math.abs(db(y, 0.2, 0.8) - db(x, 0.2, 0.8)) < 1);
  }
});

test('Coloration bypass and cleanup depth zero leave floating-point samples bit-exact', () => {
  const x = signal((t) => 1.35 * tone(120, t));
  const d = defaultColoration(rate);
  assert.deepEqual(colorize([x.slice()], rate, { ...d, mix: 0 }, noop)[0], x);
  d.saturation.on = false;
  assert.ok(neutralColoration(d));
  assert.deepEqual(colorize([x.slice()], rate, d, noop)[0], x);
  const y = x.slice();
  dewind([y], rate, { ...defaultDewind, reduction: 0 }, noop);
  assert.deepEqual(y, x);
  assert.deepEqual(dereverb([x.slice()], rate, { ...defaultDereverb, reduction: 0 }, noop).planes[0], x);
  const [trimmed] = colorize([x.slice()], rate, { ...d, output: 6 }, noop);
  assert.ok(trimmed.every((v, i) => Math.abs(v - x[i] * 10 ** 0.3) < 1e-6));
});

test('Saturation models, overdrive styles and exciter harmonics have distinct spectra', () => {
  const x = signal((t) => 0.45 * tone(3000, t));
  const d = defaultColoration(rate);
  d.mix = 100;
  const run = () => colorize([x.slice()], rate, d, noop)[0];
  const tape = run();
  assert.ok(amplitude(tape, 9000) > 0.01 && amplitude(tape, 6000) < 1e-5);
  d.saturation.style = 'tube';
  assert.ok(amplitude(run(), 6000) > 0.015);
  d.saturation.style = 'soft';
  assert.ok(Math.abs(amplitude(run(), 9000) - amplitude(tape, 9000)) > 0.001);
  d.saturation.on = false;
  d.overdrive.on = true;
  d.overdrive.tone = 16000;
  const levels = ['crunch', 'diode', 'fold'].map((s: typeof d.overdrive.style) => {
    d.overdrive.style = s;
    return Math.round(1000 * amplitude(run(), 9000));
  });
  assert.equal(new Set(levels).size, 3);
  assert.ok(Math.min(...levels) > 30);
  d.overdrive.on = false;
  d.exciter.on = true;
  d.exciter.frequency = 1000;
  for (const h of ['even', 'odd', 'both'] as const) {
    d.exciter.harmonics = h;
    const y = run();
    assert.equal(amplitude(y, 6000) > 0.005, h !== 'odd');
    assert.equal(amplitude(y, 9000) > 0.005, h !== 'even');
  }
});

test('Multiband drive isolates the selected source band and mixes the aligned residual', () => {
  const d = defaultColoration(rate);
  const sat = d.saturation;
  sat.multi = true;
  sat.bands = colorBands(rate, sat);
  sat.bands[0].drive = sat.bands[2].drive = 0;
  sat.bands[1].drive = 15;
  sat.bands[1].style = 'tube';
  const x = signal((t) => 0.27 * (tone(40, t) + tone(600, t) + tone(9000, t)));
  const y = colorize([x.slice()], rate, { ...d, mix: 100 }, noop)[0];
  assert.ok(amplitude(y, 1200) > 0.01);
  for (const f of [40, 9000]) assert.ok(Math.abs(amplitude(y, f) - 0.27) < 0.0002);
  const half = colorize([x.slice()], rate, { ...d, mix: 50 }, noop)[0];
  assert.ok(half.every((v, i) => Math.abs(v - (x[i] + y[i]) / 2) < 1e-6));
});

test('Combined effects preserve silence and stay finite on short inputs and across overlapping blocks', () => {
  for (const hz of [8000, 48000, 192000]) {
    const d = defaultColoration(hz);
    d.saturation.multi = true;
    d.saturation.bands = colorBands(hz, d.saturation);
    d.overdrive.on = d.formant.on = d.exciter.on = true;
    for (const x of [new Float32Array(4097), Float32Array.of(0.5), Float32Array.of(0, 0.5, -0.8, 0.1)]) {
      const [y] = colorize([x.slice()], hz, d, noop);
      assert.equal(x.length, y.length);
      assert.ok(y.every(Number.isFinite));
      if (x.length > 10) assert.deepEqual(y, x);
    }
  }
  const x = Float32Array.from({ length: 2 * 131072 + 13 }, (_, i) => 0.25 * tone(882, i / rate));
  const d = defaultColoration(rate);
  d.saturation.multi = true;
  d.saturation.bands = colorBands(rate, d.saturation);
  d.overdrive.on = d.exciter.on = true;
  // Shift the block boundaries but keep the same physical end of the file.
  const offset = 24000;
  const [ref] = colorize([x.slice(offset)], rate, d, noop);
  const [y] = colorize([x], rate, d, noop);
  for (let j = rate * 2; j < y.length; j++) assert.ok(Math.abs(y[j] - ref[j - offset]) < 1e-5);
});

test('formant compensation follows steep vowel resonances at a high fundamental without losing level', () => {
  const f = 329;
  const x = new Float32Array(rate);
  for (let h = 1; h * f < 8000; h++) {
    const hz = h * f;
    const level =
      0.07 *
      [
        [790, 110],
        [1230, 145],
        [2660, 210],
      ].reduce((v, [center, width]) => v + Math.exp(-0.5 * ((hz - center) / width) ** 2), 0.01);
    for (let j = 0; j < rate; j++) x[j] += level * Math.cos((2 * Math.PI * hz * j) / rate + 0.3 * Math.sin(hz));
  }
  const [left, right] = shiftFormants([x, x.map((v) => -0.5 * v)], rate, -9, 130, noop);
  assert.ok(Math.abs(db(left, 0.2, 0.8) - db(x, 0.2, 0.8)) < 0.2);
  assert.ok(amplitude(left, 2 * f) > amplitude(x, 2 * f));
  assert.ok(amplitude(left, 8 * f) < amplitude(x, 8 * f));
  assert.ok(left.every((v, j) => Math.abs(right[j] + 0.5 * v) < 1e-6));
});

test('De-wind protects sub-bass to both edges and separates a gust from a sustained note', () => {
  for (const hz of [26, 41, 68, 110]) {
    const ref = signal((t) => 0.2 * tone(hz, t) + 0.015 * tone(1450, t));
    const clean = ref.slice();
    dewind([clean], rate, defaultDewind, noop);
    assert.deepEqual(clean, ref);
  }
  let seed = 11,
    a = 0,
    b = 0;
  const reference = signal((t) => 0.18 * tone(98, t) + 0.05 * tone(2000, t));
  const wet = reference.map((v, j) => {
    const t = j / rate;
    a = 0.983 * a + 0.017 * ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32 - 0.5);
    b = 0.988 * b + 0.012 * a;
    return v + 12 * b * Math.sin(Math.PI * t) ** 4;
  });
  const error = () => wet.reduce((s, v, j) => s + (v - reference[j]) ** 2, 0);
  const before = error();
  dewind([wet], rate, defaultDewind, noop);
  assert.ok(error() < 0.6 * before);
  assert.ok(Math.abs(amplitude(wet, 2000) - 0.05) < 0.0001);
});
