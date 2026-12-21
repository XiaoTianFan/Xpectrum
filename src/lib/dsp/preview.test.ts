import { mixChannels } from '../processors/mixing';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deess, declip, image, fade, trimGate } from '../processors/dynamics';
import { applyGate } from '../processors/gate';
import { toolsFor } from '../processors/model';
import { matchEQ } from '../processors/matchEQ';
import { coefficients, magnitude } from '../processors/eq';
import { mapTime } from '../processors/warp';
import { timeReader, retime } from '../processors/retime';
import { createStretch as factory } from '../../../dsp/stretch.mjs';
import { PcmAudio } from './pcm';
import { normalizedToFrequency } from '../spectrogramView';
import { BINS } from './kernel';
import type { AudioHistoryState } from '../../store';

const rate = 48000,
  tools = toolsFor(rate);
const tone = (hz: number, level = 1) =>
  Float32Array.from({ length: rate }, (_, i) => level * Math.sin((2 * Math.PI * hz * i) / rate));
const power = (x: Float32Array) => x.reduce((a, s) => a + s * s, 0) / x.length;

test('linked de-essing attenuates the sibilant band, leaves a low tone intact and supplies an overlay', () => {
  const high = tone(6500, 0.35),
    low = tone(220, 0.35);
  const before = power(high);
  const trace = deess([high, low], rate, tools.deess);
  assert.ok(power(high) < 0.18 * before);
  assert.ok(Math.abs(power(low) - before) < 0.0002);
  assert.ok(trace.values[50] > 8 && trace.values.length === 1000);
  assert.ok(!deess([tone(100)], rate, tools.deess).values.some(Boolean));
});

test('de-clipping reduces reconstruction error, keeps float overs, and rejects long plateaus', () => {
  const source = tone(440, 1.15);
  const clipped = Float32Array.from(source, (x) => Math.max(-1, Math.min(1, x)));
  const error = () => power(clipped.map((x, i) => x - source[i]));
  const before = error();
  const { trace } = declip([clipped], rate, tools.declip);
  assert.ok(error() < 0.03 * before);
  assert.ok(clipped.some((v) => v > 1) && trace.values.some(Boolean));
  const healthy = tone(440, 1.15);
  declip([healthy], rate, tools.declip);
  assert.ok(healthy.every((s, i) => source[i] === s));
  const long = new Float32Array(rate).fill(1, 150, rate - 150);
  assert.ok(!declip([long], rate, tools.declip).trace.values.some(Boolean));
});

test('image preserves neutral stereo, moves both speakers and folds to mono at zero width', () => {
  const input = () => [Float32Array.of(0.5, 0.2), Float32Array.of(-0.5, 0.4)];
  assert.deepEqual(image(input(), rate, tools.image), input());
  const [l, r] = image(input(), rate, { ...tools.image, width: 0 });
  assert.deepEqual(l, r);
  assert.equal(l[0], 0);
  const [left, right] = image(mixChannels(input(), rate, { ...tools.mixing, left: 6 }).planes, rate, { ...tools.image, pan: 90 });
  assert.ok(Math.abs(left[0]) < 1e-6 && right[0] > 0.49);
  const mono = image([Float32Array.of(0.5)], rate, { ...tools.image, pan: -90 });
  assert.equal(mono[1][0], 0);
  assert.equal(mono[0][0], 0.5);
});

function centeredBass(hz = 120) {
  return {...tools.image, advanced: true, bands: [
    {hz: 0, initialHz: 0, width: 0}, {hz, initialHz: hz, width: 100},
  ]};
}

test('zero low-band width preserves Mid and progressively centers Side at the selected frequency for each sample rate', () => {
  assert.equal(tools.image.advanced, false);
  for (const sampleRate of [8000, 44100, 48000, 96000]) {
    // Move the crossover across the same 120 Hz side signal. The mid signal
    // overlaps it in frequency, so a high-pass on the whole mix would fail.
    const signal = Float32Array.from({ length: sampleRate }, (_, i) => Math.sin(2 * Math.PI * i * 120 / sampleRate));
    for (const [crossover, expected] of [[20, 1], [120, 0.5], [240, 0.0039], [1000, 0]]) {
      const [l, r] = image([signal.slice(), new Float32Array(sampleRate)], sampleRate, centeredBass(crossover));
      for (let i = sampleRate / 4; i < 3 * sampleRate / 4; i++) {
        assert.ok(Math.abs(l[i] + r[i] - signal[i]) < 1e-6);
        assert.ok(Math.abs(l[i] - r[i] - expected * signal[i]) < 0.0001);
      }
    }
  }
});

test('zero low-band width centers bass after panning while preserving treble timing and stereo gain', () => {
  const bass = tone(40, 0.4), treble = tone(2000, 0.3);
  const mono = bass.map((x, i) => x + treble[i]);
  const [l, r] = image([mono], rate, { ...centeredBass(), pan: 90 });
  for (let i = rate / 4; i < 3 * rate / 4; i++) {
    assert.ok(Math.abs(l[i] - bass[i] / 2) < 0.0001);
    assert.ok(Math.abs(r[i] - bass[i] / 2 - treble[i]) < 0.0001);
  }
  const short = image([Float32Array.of(1), Float32Array.of(0)], rate, centeredBass());
  assert.deepEqual(short, [Float32Array.of(0.5), Float32Array.of(0.5)]);
});

test('fade endpoints are local to each selected interval, preserving gaps', () => {
  for (const curve of ['slow', 'smooth', 'linear', 'power'] as const) {
    const data = new Float32Array(32).fill(1);
    fade(
      [data],
      [
        { start: 3, end: 9 },
        { start: 14, end: 25 },
      ],
      { ...tools.fade, curve, direction: 'out' },
    );
    assert.equal(data[3], 1);
    assert.equal(data[8], 0);
    assert.equal(data[10], 1);
    assert.equal(data[14], 1);
    assert.equal(data[24], 0);
    assert.equal(data[25], 1);
  }
});

test('trim removes only long closed gate intervals and maps the source cursor through the cut', () => {
  const x = tone(250, 0.3);
  x.fill(0, rate * 0.25, rate * 0.75);
  x.fill(0.001, rate * 0.85, rate * 0.9);
  const opt = { ...tools.gate, trim: true, hold: 0, attack: 10, release: 20, minGap: 100 };
  const trace = applyGate([x], rate, opt);
  const cut = trimGate([x], rate, trace, opt);
  assert.ok(cut.planes[0].length > rate * 0.52 && cut.planes[0].length < rate * 0.55);
  assert.equal(mapTime(cut.map, 0.4), mapTime(cut.map, 0.7));
  assert.ok(Math.abs(mapTime(cut.map, mapTime(cut.map, 0.83), true) - 0.83) < 1e-6);
  assert.ok(mapTime(cut.map, 0.89) > mapTime(cut.map, 0.86));
  assert.equal(cut.planes[0][Math.round(mapTime(cut.map, 0.87) * rate)], Math.fround(0.001));
});

test('Match EQ ignores overall level and fits an editable high-frequency tilt', () => {
  function fixture(scale: number, tilt: boolean) {
    const levels = new Uint16Array(BINS * 4);
    const float = new Float32Array(1),
      view = new Uint32Array(float.buffer);
    for (let i = 0; i < levels.length; i++) {
      const hz = normalizedToFrequency((i % BINS) / (BINS - 1), rate);
      float[0] = scale * (tilt ? 1 + hz / 800 : 1);
      levels[i] = view[0] >>> 15;
    }
    return { sampleRate: rate, spectrogram: { frames: 4, channels: 1, tiles: [{ levels }] } } as AudioHistoryState;
  }
  const dry = fixture(1, false);
  assert.ok(matchEQ(dry, fixture(2, false)).every((b) => b.gain === 0));
  const bands = matchEQ(dry, fixture(0.5, true));
  const filters = coefficients({ ...tools.eq, bands }, rate);
  assert.ok(magnitude(filters, 8000, rate) > 2 * magnitude(filters, 100, rate));
  assert.ok(bands.length === 8 && bands.every((b) => Math.abs(b.gain) <= 12));
});

test('pitch and stretch stream stereo pages at the cursor without rendering earlier audio', async () => {
  const planes = [tone(440, 1.25), tone(220, 0.4)],
    src = PcmAudio.fromChannels(planes, rate),
    span = { start: 0, end: rate };
  for (const effect of [
    { ...tools.pitch, semitones: 2 },
    { ...tools.stretch, percent: 125 },
    { ...tools.stretch, percent: 120, algorithm: 'rhythm' as const },
    { ...tools.stretch, percent: 80, preserve: false },
  ]) {
    const reader = await timeReader(src, effect, span, factory);
    const seen: number[] = [];
    const preview = PcmAudio.stream(rate, 2, reader.size, reader.chunk, (offset, n) => {
      seen.push(offset);
      return reader.read(offset, n);
    });
    const x = preview.read(0, 23999, 4096);
    // Ask for exactly the intersecting pages and no earlier audio.
    // Spectral previews use smaller pages for faster cursor seeks.
    const expected: number[] = [];
    for (let i = 23999 - (23999 % reader.chunk); i < 23999 + x.length; i += reader.chunk) expected.push(i);
    assert.deepEqual(seen, expected);
    assert.ok(power(x) > 0.1 && seen[0] > 0 && seen.length * reader.chunk <= 8192);
    const pages = seen.length;
    assert.ok(power(preview.read(1, 23999, 4096)) > 0.01 && pages === seen.length);
    const result = await retime(planes, rate, effect, span, () => {}, factory);
    assert.equal(result.planes[0].length, preview.length);
    assert.ok(result.planes[0].some((s) => Math.abs(s) > 1));
    assert.ok(preview.read(1, 0, reader.chunk).every(Number.isFinite));
  }
});

test('De-ess avoids mistaking a click or sustained off-band notes for sibilance', () => {
  const impulse = new Float32Array(rate);
  impulse[rate / 2 + 23] = 1;
  for (const dry of [impulse, tone(3500, 0.45), tone(12500, 0.45), tone(6500, 0.03)]) {
    const wet = dry.slice();
    const trace = deess([wet], rate, tools.deess);
    assert.ok(!trace.values.some(Boolean));
    assert.deepEqual(wet, dry);
  }
});

test('De-ess follows RMS excess, keeps center gain calibrated and preserves relative channel levels', () => {
  for (const sr of [8000, 16000, 44100, 48000, 96000, 192000]) {
    const f = Math.min(6500, sr * 0.45);
    const left = Float32Array.from({ length: sr }, (_, i) => Math.sin(2 * Math.PI * f * i / sr) * Math.SQRT2 * 0.1);
    const right = left.map((v) => -v / 8);
    const { values, right: quieter } = deess([left, right], sr, { ...tools.deess, frequency: f, threshold: -26 });
    assert.ok(values[100] > 5.8 && values[100] < 6.5, sr + ' Hz RMS excess ' + values[100]);
    assert.equal(quieter[100], values[100]);
    assert.deepEqual(right, left.map((v) => -v / 8));
    assert.ok(Math.abs(10 * Math.log10(power(left.subarray(sr / 10, sr * 0.9))) + 26) < 0.5);
  }
});

test('De-ess attack preserves the front of a consonant and releases only the reduction it reached', () => {
  for (const sr of [8000, 16000, 44100, 48000, 96000, 192000]) {
    const step = Math.round(sr / 1000);
    const f = Math.min(6500, sr * 0.45);
    const source = (ms: number) => Float32Array.from({ length: step * 520 + 7 }, (_, i) =>
      i >= step * 60 && i < step * (60 + ms) ? 0.4 * Math.sin(2 * Math.PI * f * i / sr) : 0,
    );
    const dry = source(350);
    let previous = 10;
    for (const attack of [0, 5, 10, 25, 50]) {
      const opt = { ...tools.deess, attack, frequency: f };
      const x = dry.slice();
      const right = x.map((v) => -v / 4);
      const trace = deess([x, right], sr, opt);
      const diff = (a: number, b: number) => 10 * Math.log10(
        power(dry.subarray(a * step, b * step)) / power(x.subarray(a * step, b * step)),
      );
      const first = diff(60, 65);
      assert.ok(first < previous - 0.3 && first > 0, sr + ' Hz ' + attack + ' ms ' + first + ' dB');
      previous = first;
      assert.ok(Math.abs(diff(300, 310) - opt.reduction) < 0.15);
      assert.ok(x.every((v, i) => Math.abs(v + 4 * right[i]) < 1e-6));
      assert.ok(trace.values.every((v) => v >= 0 && v <= opt.reduction));
      if (attack === 0) assert.ok(first > 8.5);
      if (attack >= 25) {
        const short = source(11);
        for (let i = 71 * step; i < 170 * step; i++) short[i] = 0.12 * Math.sin(2 * Math.PI * 180 * i / sr);
        const a = deess([short], sr, { ...opt, release: 300 }).values;
        assert.ok(Math.max(...a) < 4.8);
        assert.ok(a.indexOf(Math.max(...a)) <= 74);
      }
    }
    assert.ok(previous < 1.05);
  }
});
