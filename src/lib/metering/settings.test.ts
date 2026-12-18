import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Analyzer, type Readings } from './analyzer';
import { meterIds, type MeterId } from './catalog';
import { frequencyScale } from './frequency';
import { controls, defaults, loudnessReference, readSettings, settingsKey, type Field, type Settings } from './settings';

const rate = 48000;
const samples = (hz: number, amp = 1, count = 1920) =>
  Float32Array.from({ length: count }, (_, i) => amp * Math.sin(i * 2 * Math.PI * hz / rate));
const close = (a: number, b: number, delta = 1e-4) =>
  assert.ok(Math.abs(a - b) < delta, a + ' differs from ' + b);
function feed(a: Analyzer, active: MeterId[], channels: Float32Array[], count: number) {
  let frame: Readings;
  while (count-- > 0) frame = a.process(channels, active);
  return frame;
}

test('all controls have valid defaults and storage only restores known, valid options', t => {
  for (const id of meterIds) {
    const fields = Object.values<Field>(controls[id]);
    assert.ok(fields.length >= 2);
    for (const field of fields) {
      assert.ok(field.choices.some(([value]) => value === field.initial), id + ' ' + field.label);
    }
  }
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  t.after(() => original ? Object.defineProperty(globalThis, 'localStorage', original) : Reflect.deleteProperty(globalThis, 'localStorage'));
  let data = JSON.stringify({ levels: { channels: 'ms', rmsMs: -1, bogus: true }, image: null, spectrum: { high: '2000' } });
  Object.defineProperty(globalThis, 'localStorage', { configurable: true,
    value: { getItem(key: string) { assert.equal(key, settingsKey); return data; } } });
  const expected = structuredClone(defaults);
  expected.levels.channels = 'ms';
  assert.deepEqual(readSettings(), expected);
  data = JSON.stringify({ pitch: { response: 140 } }); // Existing preferences predate the gate.
  assert.deepEqual(readSettings().pitch, { ...defaults.pitch, response: 140 });
  for (const gateDb of [-78, -51, -6]) {
    data = JSON.stringify({ pitch: { gate: 'off', gateDb } });
    assert.deepEqual(readSettings().pitch, { ...defaults.pitch, gate: 'off', gateDb });
  }
  for (const gateDb of ['-51', -79, -5, -30.5, null]) {
    data = JSON.stringify({ pitch: { gate: true, gateDb } });
    assert.deepEqual(readSettings().pitch, defaults.pitch);
  }
  data = '{';
  assert.deepEqual(readSettings(), defaults);
});

test('mid and side level, VU and waveform paths are independent and mono stays mono', () => {
  const s = structuredClone(defaults);
  s.levels.channels = s.waveform.channels = 'ms';
  const active: MeterId[] = ['levels', 'vu', 'waveform'];
  const l = samples(1000, 10 ** (-18 / 20));
  const r = l.map(v => -v);
  const a = new Analyzer(rate, s);
  const f = feed(a, active, [l, r], 30);
  assert.equal(f.left.peak, -Infinity);
  close(f.right.peak, -18);
  close(f.left.vu, 0, 0.02);
  close(f.right.vu, 0, 0.02);
  assert.ok(f.wave.values.every((v, i) => i % 4 >= 2 || !v));
  const swap = structuredClone(s);
  swap.levels.channels = 'lr';
  swap.vu.channels = 'ms';
  a.configure(swap);
  const g = feed(a, active, [l, l], 30);
  close(g.right.peak, -18);
  assert.equal(g.right.vu, -Infinity);
  const mono = new Analyzer(rate, s).process([l], active);
  close(mono.left.peak, -18);
  assert.equal(mono.right, undefined);
});

test('a waveform window wraps on the exact sample at nonintegral samples per column', () => {
  for (const hz of [8000, 22050, 44100, 96000]) {
    const s = structuredClone(defaults);
    s.waveform.seconds = 1;
    const a = new Analyzer(hz, s);
    const block = new Float32Array(hz - 1).fill(0.5);
    a.process([block], ['waveform']);
    const last = a.process([new Float32Array([-0.25])], ['waveform']).wave;
    assert.equal(last.head, 0);
    assert.equal(last.values.at(-4), -0.25);
    const next = a.process([new Float32Array([0.1])], ['waveform']).wave;
    assert.equal(next.head, 1);
    close(next.values[0], 0.1);
  }
});

test('RMS, peak hold, VU response and balance timing follow their own settings', () => {
  const s = structuredClone(defaults);
  Object.assign(s.levels, { hold: -1, rmsMs: 50, decay: 60 });
  s.vu.response = 100;
  s.balance.response = 1000;
  const a = new Analyzer(rate, s), b = new Analyzer(rate);
  const ids: MeterId[] = ['levels', 'vu', 'balance', 'correlation'];
  const l = samples(1000, 0.2), z = samples(0);
  const f = a.process([l, z], ids);
  const g = b.process([l, z], ids);
  assert.ok(f.left.rms > g.left.rms && f.left.vu > g.left.vu);
  const after = feed(a, ids, [z, l], 8);
  const ref = feed(b, ids, [z, l], 8);
  assert.ok(after.left.peak < ref.left.peak && after.balance < ref.balance);
  close(after.left.hold, f.left.peak);
  close(feed(a, ids, [z, z], 100).left.hold, f.left.peak);
});

test('multi-band correlation isolates in-phase bass and inverted treble, omitting silent and one-sided bands', () => {
  const s = structuredClone(defaults);
  s.correlation.mode = 'bands';
  const bass = samples(100, 0.3), treble = samples(5000, 0.3);
  const l = bass.map((v, i) => v + treble[i]), r = bass.map((v, i) => v - treble[i]);
  for (const bands of [3, 6, 10, 15, 30]) {
    s.correlation.bands = bands;
    const f = feed(new Analyzer(rate, s), ['correlation'], [l, r], 30);
    const pos = (freq: number) => Math.floor(frequencyScale(rate).position(freq) * bands);
    assert.equal(f.bandCorrelation.length, bands);
    close(f.bandCorrelation[pos(100)], 1);
    close(f.bandCorrelation[pos(5000)], -1);
    close(f.correlation, 0);
    assert.equal(f.spectrum, undefined);
  }
  const z = samples(0);
  for (const input of [[l, z], [z, z]]) {
    assert.ok(feed(new Analyzer(rate, s), ['correlation'], input, 10).bandCorrelation.every(Number.isNaN));
  }
});

test('frequency axes, smoothing and response map physical frequencies without changing the waterfall', () => {
  const raw = new Analyzer(rate);
  const tone = samples(1875, 0.5);
  const enabled: MeterId[] = ['spectrum', 'waterfall'];
  const baseline = feed(raw, enabled, [tone], 20);
  for (const axis of ['linear', 'mel', 'log'] as const) {
    const s = structuredClone(defaults);
    Object.assign(s.spectrum, { axis, high: 4000, low: 200, response: 500, hold: 'off' });
    const scale = frequencyScale(rate, s.spectrum);
    close(scale.frequency(scale.position(1800)), 1800);
    const a = new Analyzer(rate, s);
    const f = feed(a, enabled, [tone], 20);
    const max = Math.max(...f.spectrum), i = f.spectrum.indexOf(max);
    close(scale.frequency((i + 0.5) / f.spectrum.length), 1875, 17);
    assert.equal(f.hold, undefined);
    assert.deepEqual(f.waterfall, baseline.waterfall);
    const release = feed(a, enabled, [samples(0)], 10);
    assert.ok(Math.max(...release.spectrum) > -25);
    assert.ok(Math.max(...release.waterfall) < -110);
  }
  const s = structuredClone(defaults);
  s.spectrum.smoothing = 3;
  const blurred = feed(new Analyzer(rate, s), enabled, [tone], 20);
  assert.ok(Math.max(...blurred.spectrum) < Math.max(...baseline.spectrum) - 6);
  assert.deepEqual(blurred.waterfall, baseline.waterfall);
  assert.equal(frequencyScale(8000).high, 4000);
});

test('loudness response smooths display only, calibration leaves program measurement intact', () => {
  const s = structuredClone(defaults);
  s.loudness.response = 500;
  s.loudness.reference = 'atsc';
  s.loudness.units = 'relative';
  assert.deepEqual(loudnessReference(s.loudness), { target: -24, unit: 'LKFS', relative: true });
  const a = new Analyzer(rate, s);
  const enabled: MeterId[] = ['loudness', 'history', 'dynamics'];
  feed(a, enabled, [samples(1000, 0.3)], 110);
  const f = feed(a, enabled, [samples(1000, 0.03)], 15);
  assert.ok(f.loudness.momentary > f.history.momentary + 6);
  close(f.loudness.integrated, f.history.integrated);
  assert.equal(f.dynamics.blocks, f.loudness.blocks);
});

test('individual program resets split only the requested session, including peak memory', () => {
  const a = new Analyzer(rate);
  const enabled: MeterId[] = ['loudness', 'history', 'dynamics', 'truePeak'];
  const high = samples(1000, 0.5), low = samples(1000, 0.05);
  const ref = feed(a, enabled, [high], 100);
  a.resetMeter('loudness');
  a.resetMeter('truePeak');
  const first = feed(a, enabled, [low], 25);
  close(first.loudness.integrated, -29.04, 0.15);
  assert.equal(first.loudness.blocks, 10);
  assert.equal(first.history.blocks, 50);
  assert.equal(first.dynamics.blocks, 50);
  assert.ok(first.history.integrated > first.loudness.integrated + 15);
  close(first.truePeak.left.hold, ref.truePeak.left.hold - 20, 0.01);
  assert.ok(first.dynamics.plr > 2);
  a.resetMeter('history');
  const next = feed(a, enabled, [low], 5);
  assert.equal(next.loudness.blocks, 12);
  assert.equal(next.dynamics.blocks, 52);
  assert.equal(next.history.blocks, 2);
  assert.ok(next.history.history.every(v => v === -Infinity));
  a.resetMeter('dynamics');
  const last = feed(a, enabled, [low], 10);
  assert.equal(last.history.blocks, 6);
  assert.equal(last.loudness.blocks, 16);
  assert.equal(last.dynamics.blocks, 4);
  assert.equal(last.dynamics.range, undefined);
  close(last.truePeak.left.hold, first.truePeak.left.hold);
});

test('the ungated standard includes silence without changing the gated program value', () => {
  const a = new Analyzer(rate);
  const tone = samples(1000, 0.1);
  const active: MeterId[] = ['loudness'];
  const first = feed(a, active, [tone, tone], 100).loudness;
  const s = structuredClone(defaults);
  s.loudness.reference = 'legacy';
  a.configure(s);
  const silent = samples(0);
  const second = feed(a, active, [silent, silent], 100).loudness;
  close(first.integrated, first.ungated, 0.02);
  close(first.ungated - second.ungated, 10 * Math.log10(2), 0.01);
  close(second.integrated, first.integrated, 0.25);
  assert.equal(second.blocks, 80);
});

test('every local reset preserves other filters, windows, traces, histories and peak holds', () => {
  const s = structuredClone(defaults);
  s.correlation.mode = 'bands';
  const input = [samples(400, 0.5), samples(900, 0.3)];
  const next = [samples(1000, 0.03), samples(5000, 0.04)];
  for (const id of meterIds) {
    const a = new Analyzer(rate, s);
    const b = new Analyzer(rate, s);
    feed(a, meterIds, input, 10);
    feed(b, meterIds, input, 10);
    a.resetMeter(id);
    const testFrame = a.process(next, meterIds);
    const ref = b.process(next, meterIds);
    // Compare the immediately following block, before signal histories can converge.
    const snapshot = (f: Readings) => ({
      levels: [f.left.peak, f.left.hold, f.left.rms, f.right.peak, f.right.hold, f.right.rms],
      vu: [f.left.vu, f.right.vu], loudness: f.loudness, history: f.history, dynamics: f.dynamics,
      correlation: [f.correlation, f.bandCorrelation], spread: f.spread, balance: f.balance,
      truePeak: f.truePeak, waterfall: f.waterfall, spectrum: [f.spectrum, f.hold],
      image: f.scope, waveform: f.wave, pitch: f.pitch,
    });
    const actual = snapshot(testFrame), expected = snapshot(ref);
    for (const other of meterIds) {
      if (id !== other) assert.deepEqual(actual[other], expected[other], id + ' changed ' + other);
    }
  }
});

test('full spectrum shows signal above 20 kHz without changing the standard waterfall or lower-rate limits', () => {
  const settings = structuredClone(defaults);
  Object.assign(settings.spectrum, { low: 12000, high: 0, axis: 'linear' });
  for (const sr of [44100, 48000, 96000]) {
    const range = frequencyScale(sr, settings.spectrum);
    assert.equal(range.high, sr / 2);
    assert.equal(range.low, 12000);
    const samples = Float32Array.from({ length: sr * .25 }, (_, i) => .25 * Math.sin(i * Math.PI * .9375));
    const flags: MeterId[] = ['spectrum', 'waterfall'];
    const normal = new Analyzer(sr).process([samples], flags);
    const full = new Analyzer(sr, settings).process([samples], flags);
    assert.ok(Math.max(...normal.spectrum) < -85);
    const peak = Math.max(...full.spectrum);
    close(peak, 20 * Math.log10(.25), .01);
    const frequency = range.frequency((full.spectrum.indexOf(peak) + .5) / full.spectrum.length);
    close(frequency, sr * .9375 / 2, (range.high - range.low) / full.spectrum.length);
    assert.deepEqual(full.waterfall, normal.waterfall);
  }
  const lower = frequencyScale(16000, settings.spectrum);
  assert.equal(lower.low, 20);
  assert.equal(lower.high, 8000);
  close(lower.frequency(lower.position(1500)), 1500);
});
