import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Analyzer, Readings } from './analyzer';
import { meterIds, MIN_HZ, maxHz, SPECTRUM_BINS, WAVE_COLUMNS } from './catalog';

function near(actual: number, expected: number, tolerance: number) {
  assert.ok(Math.abs(actual - expected) < tolerance, `${actual} differs from ${expected}`);
}

function tone(rate: number, length: number, amplitude: number, frequency = 1000) {
  return Float32Array.from({ length }, (_, i) => amplitude * Math.sin(2 * Math.PI * frequency * i / rate));
}

function feed(analyzer: Analyzer, channels: Float32Array[], size = 2048, active = meterIds) {
  let last: Readings;
  for (let i = 0; i < channels[0].length; i += size) {
    last = analyzer.process(channels.map(s => s.subarray(i, i + size)), active);
  }
  return last!;
}

test('1 kHz reference sine matches LUFS, VU, peak and RMS at 44.1 and 48 kHz', () => {
  for (const rate of [44100, 48000]) {
    const signal = tone(rate, rate * 4, 10 ** (-18 / 20));
    const mono = feed(new Analyzer(rate), [signal], 1920);
    near(mono.left.peak, -18, 0.01);
    near(mono.left.rms, -21.01, 0.04);
    near(mono.left.vu, 0, 0.03);
    assert.equal(mono.right, undefined);
    near(mono.loudness.integrated, -21.01, 0.1);
    near(mono.correlation, 1, 1e-6);
    assert.ok(mono.spread.every(n => n < 0.001));
    const stereo = feed(new Analyzer(rate), [signal, signal], 1024);
    near(stereo.loudness.integrated, -18, 0.1);
    near(stereo.loudness.shortTerm, -18, 0.1);
    near(stereo.loudness.momentary, -18, 0.1);
    assert.equal(stereo.loudness.blocks, 40);
    near(stereo.seconds, 4, 1e-6);
  }
});

test('phase, frequency and side-energy readouts distinguish mono and opposite phase', () => {
  const rate = 48000;
  const hz = 1875;
  const signal = tone(rate, rate, 0.5, hz);
  const anti = feed(new Analyzer(rate), [signal, signal.map(x => -x)]);
  near(anti.correlation, -1, 1e-6);
  assert.ok(anti.scope.every((v, i) => i % 2 === 0 || v === 0));
  const peak = Math.max(...anti.spectrum);
  near(peak, -6.0206, 0.05);
  const bin = anti.spectrum.indexOf(peak);
  near(MIN_HZ * (maxHz(rate) / MIN_HZ) ** ((bin + 0.5) / SPECTRUM_BINS), hz, 30);
  assert.ok(Math.max(...anti.spread) > 0.999);
  const quarter = feed(new Analyzer(rate), [signal, signal.map((_, i) => 0.5 * Math.cos(2 * Math.PI * hz * i / rate))]);
  near(quarter.correlation, 0, 0.01);
  near(quarter.spread[quarter.spread.length - 11], 0.5, 0.01);
  const hardLeft = feed(new Analyzer(rate), [new Float32Array([1]), new Float32Array([0])]);
  assert.deepEqual([...hardLeft.scope], [-0.5, 0.5]);
  const hardRight = feed(new Analyzer(rate), [new Float32Array([0]), new Float32Array([1])]);
  assert.deepEqual([...hardRight.scope], [0.5, 0.5]);
});

test('the absolute and relative gates exclude quiet blocks and handle silence', () => {
  const rate = 48000;
  const analyzer = new Analyzer(rate);
  const active = ['loudness', 'history'] as const;
  const silent = feed(analyzer, [new Float32Array(rate * 4)], 1001, [...active]);
  assert.equal(silent.loudness.integrated, -Infinity);
  feed(analyzer, [tone(rate, rate * 12, 0.1)], 1717, [...active]);
  const quiet = feed(analyzer, [tone(rate, rate * 13, 0.001)], 2048, [...active]);
  near(quiet.loudness.integrated, -23.01, 0.25);
  near(quiet.loudness.shortTerm, -63.01, 0.1);
  assert.equal(quiet.loudness.blocks, 290);
  assert.equal(quiet.spectrum, undefined);
  assert.equal(quiet.left, undefined);
  assert.equal(quiet.scope, undefined);
});

test('intersample peaks, balance, crest and loudness range are independent optional measurements', () => {
  // A quarter-rate sine at 45° has sample peaks 3.01 dB below its actual peak.
  const rate = 48000;
  const wave = Float32Array.from({ length: rate }, (_, i) => {
    const envelope = Math.min(1, i / 2000, (rate - i) / 2000);
    return 0.8 * envelope * Math.sin(i * Math.PI / 2 + Math.PI / 4);
  });
  for (const block of [127, 1920]) {
    const left = feed(new Analyzer(rate), [wave, new Float32Array(rate)], block, ['levels', 'truePeak', 'balance']);
    near(left.left.hold, 20 * Math.log10(0.8) - 3.01, 0.01);
    near(left.truePeak.left.hold, 20 * Math.log10(0.8), 0.02);
    assert.equal(left.truePeak.right.hold, -Infinity);
    assert.equal(left.balance, -1);
    const right = feed(new Analyzer(rate), [wave.map(n => n / 2), wave], block, ['balance']);
    near(right.balance, 0.6, 1e-6);
    assert.equal(right.truePeak, undefined);
    assert.equal(right.dynamics, undefined);
  }
  const analyzer = new Analyzer(rate);
  const low = tone(rate, rate * 7, 0.05);
  const high = tone(rate, rate * 7, 0.2);
  const steady = feed(analyzer, [low, low], 1920, ['dynamics']);
  near(steady.dynamics.crest, 3.01, 0.01);
  near(steady.dynamics.plr, 0, 0.1);
  assert.equal(steady.dynamics.range, 0);
  const stepped = feed(analyzer, [high, high], 1920, ['dynamics']);
  near(stepped.dynamics.range, 12.04, 0.1);
  assert.equal(stepped.truePeak, undefined);
});

test('history rings wrap, partial frames work and unselected meters do not publish data', () => {
  const rate = 8000;
  const signal = tone(rate, 65 * rate, 0.25);
  const analyzer = new Analyzer(rate);
  const f = feed(analyzer, [signal], 313, ['history', 'waveform']);
  assert.equal(f.loudness, undefined);
  assert.equal(f.history.blocks, 650);
  assert.equal(f.history.history.length, 1200);
  assert.equal(f.wave.values.length, WAVE_COLUMNS * 4);
  assert.equal(f.wave.head, 400);
  assert.ok(f.wave.values.every((value, i) => value === (i % 2 ? 0.25 : -0.25)));
  const off = analyzer.process([signal.subarray(0, 100)], []);
  assert.deepEqual(Object.keys(off), ['rate', 'mono', 'seconds']);
});
