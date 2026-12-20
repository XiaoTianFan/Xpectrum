import assert from 'node:assert/strict';
import { test } from 'node:test';
import { stretchSource } from '../../../dsp/stretch.mjs';
import { repair } from '../processors/repair';
import { declick, dehum, denoise, noiseProfile } from '../processors/restore';
import { toolsFor } from '../processors/model';
import { retime, timeReader } from '../processors/retime';
import { joinWarps, makeWarp, mapTime, neutralTime, straight, stretchFrames } from '../processors/warp';
import { align } from '../processors/alignment';
import { useAppStore, type AudioHistoryState, type SelectionArea } from '../../store';
import { PcmAudio } from './pcm';
import { PlaybackLoop } from './playbackLoop';
import { readReference } from '../metering/comparison';

const rate = 48000,
  defaults = toolsFor(rate),
  tick = () => {};
const range = (startX: number, endX: number): SelectionArea => ({
  id: 's',
  type: 'time',
  startX,
  endX,
  startY: 0,
  endY: 1,
});
const signal = (frequency: number, seconds = 2) =>
  Float32Array.from({ length: rate * seconds }, (_, i) => 0.2 * Math.sin((i * frequency * 2 * Math.PI) / rate));
function noise(n: number, seed = 143) {
  return Float32Array.from({ length: n }, () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 2 ** 32 - 0.5;
  });
}
function rms(x: Float32Array) {
  return Math.sqrt(x.reduce((n, v) => n + v * v, 0) / x.length);
}
function frequency(x: Float32Array, a: number, b: number) {
  let crossings = 0;
  for (let j = rate * a; j < rate * b; j++) if (x[j] <= 0 && x[j + 1] > 0) crossings++;
  return crossings / (b - a);
}
const near = (a: number, b: number, tolerance = 0.001) => assert.ok(Math.abs(a - b) <= tolerance, a + ' vs ' + b);
const init = async () =>
  (await import('data:text/javascript;base64,' + Buffer.from(stretchSource()).toString('base64'))).default();

test('spectral repair restores an off-bin tone across a dropout, using undamaged neighbors', () => {
  const clean = signal(431),
    x = clean.slice();
  x.fill(0, 45000, 51000);
  const y = repair(x, rate, defaults.repair, { selections: [range(0.45, 0.55)], inverted: false }, tick);
  assert.deepEqual(x.subarray(0, 41000), y.subarray(0, 41000));
  const error = y.map((v, j) => v - clean[j]);
  assert.ok(rms(error.subarray(45200, 50800)) < 0.01);
  assert.throws(
    () => repair(x, rate, defaults.repair, { selections: [range(0, 1)], inverted: false }, tick),
    /surrounding/,
  );
});

test('noise print attenuates background hiss during music while preserving its fundamental', () => {
  const tone = signal(440);
  tone.fill(0, 0, rate / 2);
  const x = noise(tone.length).map((v, j) => 0.07 * v + tone[j]);
  const y = denoise(
    x,
    { ...defaults.denoise, profile: { seconds: 0.5, power: [noiseProfile(x, [{ start: 0, end: rate / 2 }])] } },
    tick,
  );
  const error = y.map((v, j) => v - tone[j]);
  assert.ok(rms(error.subarray(rate)) < 0.012);
  assert.ok(rms(y.subarray(0, rate / 3)) < 0.012);
  near(rms(y.subarray(rate)), rms(tone.subarray(rate)), 0.004);
});

test('de-click and de-crackle interpolate localized impulses and preserve smooth audio', () => {
  const clean = signal(432),
    x = clean.slice();
  x[21464] = 0.98;
  x[28414] = -0.99;
  const { samples, count } = declick(x, rate, defaults.declick);
  assert.equal(count, 2);
  near(samples[21464], clean[21464], 0.006);
  near(samples[28414], clean[28414], 0.006);
  assert.deepEqual(samples.subarray(40000), clean.subarray(40000));
});

test('hum tracking removes a drifting mains tone and second harmonic on both channels', () => {
  const clean = signal(442),
    x = clean.map((v, j) => {
      const t = j / rate,
        phase = 2 * Math.PI * (49.7 * t + 0.15 * t * t);
      return v + 0.1 * Math.cos(phase) + 0.05 * Math.sin(2 * phase);
    });
  const { planes } = dehum([x, x.map((v) => -v)], rate, defaults.dehum, tick);
  const error = planes[0].map((v, j) => v - clean[j]);
  assert.ok(rms(error.subarray(rate * 0.3, rate * 1.7)) < 0.008);
  assert.ok(planes[1].every((v, j) => v === -planes[0][j]));
});

test('pitch uses semitones and cents, preserves length and follows a drawn curve', async () => {
  const x = signal(440),
    span = { start: 0, end: x.length };
  const opt = { ...defaults.pitch, semitones: 11, cents: 100 };
  const {
    planes: [y],
  } = await retime([x], rate, opt, span, tick, init);
  assert.equal(y.length, x.length);
  near(frequency(y, 0.5, 1.5), 880, 1);
  const {
    planes: [z],
  } = await retime(
    [x],
    rate,
    {
      ...defaults.pitch,
      automate: true,
      line: [
        { x: 0, y: 0 },
        { x: 0.4, y: 0 },
        { x: 0.6, y: 12 },
        { x: 1, y: 12 },
      ],
    },
    span,
    tick,
    init,
  );
  near(frequency(z, 0.25, 0.75), 440, 2);
  near(frequency(z, 1.25, 1.75), 880, 2);
});

test('stretch has two pitch-preserving paths and bandlimited varispeed, with untouched splices', async () => {
  const x = signal(440),
    span = { start: rate / 2, end: rate * 1.5 };
  for (const algorithm of ['rhythm', 'music', 'tape'] as const) {
    const {
      planes: [y],
    } = await retime(
      [x],
      rate,
      {
        ...defaults.stretch,
        percent: 200,
        preserve: algorithm !== 'tape',
        algorithm: algorithm === 'music' ? 'music' : 'rhythm',
      },
      span,
      tick,
      init,
    );
    assert.equal(y.length, rate * 3);
    near(frequency(y, 1, 2), algorithm === 'tape' ? 220 : 440, 3);
    assert.deepEqual(x.subarray(0, span.start), y.subarray(0, span.start));
    assert.deepEqual(x.subarray(span.end), y.subarray(span.end + rate));
  }
});

test('pins warp a transient and time maps compose across repeated edits', async () => {
  const x = new Float32Array(2 * rate);
  x[rate / 2] = 1;
  const pins = [straight()[0], { x: 0.25, y: 0.5 }, straight()[1]];
  const {
    planes: [y],
    map,
  } = await retime([x], rate, { ...defaults.stretch, pins, preserve: false }, { start: 0, end: x.length }, tick, init);
  // Downsampling immediately after this pin filters the impulse.
  assert.ok(y[rate] > 0.6);
  assert.equal(y.indexOf(y.reduce((a, b) => Math.max(a, b), 0)), rate);
  near(mapTime(map, 0.5), 1);
  const twice = joinWarps(map, map);
  for (let t = 0; t <= 2; t += 0.05) {
    near(mapTime(twice, t), mapTime(map, mapTime(map, t)));
    near(mapTime(twice, mapTime(twice, t), true), t);
  }
});

test('automatic alignment measures arbitrary sample offsets, polarity and gain, rejecting silence', () => {
  const x = noise(rate * 4).map((v, i) => v * (0.5 + 0.45 * Math.sin(i * 0.0004)));
  const y = new Float32Array(x.length + 12345);
  y.set(
    x.map((v) => -0.35 * v),
    12345,
  );
  const a = { x, rate },
    b = { x: y, rate };
  near(align(a, b).seconds, 12345 / rate, 1 / rate);
  near(align(b, a).seconds, -12345 / rate, 1 / rate);
  assert.equal(align(a, { x: new Float32Array(x.length), rate }), null);
  assert.equal(align(a, { x: noise(x.length, 777), rate }), null);
});

test('time matching shifts parked playheads, loop cuts and overlaid meter samples without editing', () => {
  const x = noise(rate * 2),
    y = new Float32Array(x.length + rate / 4);
  y.set(x, rate / 4);
  const file = (x: Float32Array) =>
    ({
      audioBuffer: PcmAudio.fromChannels([x], rate),
      sampleRate: rate,
      duration: x.length / rate,
    }) as AudioHistoryState;
  const a = file(x),
    b = file(y);
  const s = useAppStore.getState;
  s().openFiles([{ audio: a }, { audio: b }]);
  useAppStore.setState({
    alignment: { reference: 0, offsets: { 0: { seconds: 0, score: 1 }, 1: { seconds: 0.25, score: 1 } } },
  });
  s().addSelection(range(0.25, 0.5));
  s().toggleLoop();
  s().setPlayheadProgress(30);
  s().switchRecording(1);
  near(s().playheadProgress * 0.01 * b.duration, 0.85);
  near(s().loopOverride[0].startX * b.duration, 0.75);
  const clock = new PlaybackLoop(a.audioBuffer, [range(0.25, 0.5)]);
  const [ref] = readReference(clock, 0, rate, b.audioBuffer, undefined, 0.25);
  assert.deepEqual(clock.read(0, 0, rate), ref);
  assert.deepEqual(
    readReference(b.audioBuffer, rate / 4 - 1, rate / 4 + 2, a.audioBuffer, undefined, -0.25)[0],
    Float32Array.of(0, x[0], x[1]),
  );
  s().closeAll();
  assert.equal(s().alignment, null);
});

test('a full-band dropout spanning multiple tiles and one-sided edge windows remain finite', () => {
  const x = signal(431, 5);
  x.fill(0, rate, 4 * rate);
  const y = repair(x, rate, defaults.repair, { selections: [range(0.2, 0.8)], inverted: false }, tick);
  near(rms(y.subarray(2 * rate, 3 * rate)), 0.2 / Math.SQRT2, 0.01);
  const tail = new Float32Array(Math.round(rate * 0.32) + 1);
  assert.ok(dehum([tail], rate, defaults.dehum, tick).planes[0].every(Number.isFinite));
});

test('stretch integrates the curve over output time, with a sample-accurate endpoint and invertible seek map', () => {
  const opt = { ...defaults.stretch, mode: 'curve' as const, percent: 125 };
  const span = { start: 0, end: 2 * rate };
  for (const y of [-1, 0, 1]) {
    const constant = {
      ...opt,
      curve: [
        { x: 0, y },
        { x: 1, y },
      ],
    };
    const n = stretchFrames(constant, span.end);
    assert.equal(n, 2 * rate * 1.25 * 2 ** y);
    assert.deepEqual(makeWarp(constant, span, rate, span.end), [
      { x: 0, y: 0 },
      { x: 2, y: n / rate },
    ]);
    assert.equal(neutralTime({ ...constant, percent: 100 }), y === 0);
  }
  const rising = {
    ...opt,
    curve: [
      { x: 0, y: 0 },
      { x: 1, y: 1 },
    ],
  };
  const warp = makeWarp(rising, span, rate, span.end);
  const end = Math.round(5 * Math.LN2 * rate) / rate;
  assert.equal(warp.at(-1).y, end);
  assert.equal(warp.at(-1).x, 2);
  assert.ok(warp.every((q, i) => !i || (q.x > warp[i - 1].x && q.y > warp[i - 1].y)));
  for (let t = 0; t < 1; t += 0.007) {
    const source = mapTime(warp, t * end, true);
    near(source, 4 * (1 - 2 ** -t), 1 / rate);
    near(mapTime(warp, source), t * end, 1e-8);
  }
});

test('curve audio changes speed locally with pitch preservation or varispeed across preview pages', async () => {
  const x = signal(440);
  const span = { start: 0, end: x.length };
  const opt = {
    ...defaults.stretch,
    mode: 'curve' as const,
    curve: [
      { x: 0, y: -1 },
      { x: 0.35, y: -1 },
      { x: 0.65, y: 1 },
      { x: 1, y: 1 },
    ],
  };
  for (const algorithm of ['music', 'rhythm', 'tape'] as const) {
    const effect = {
      ...opt,
      preserve: algorithm !== 'tape',
      algorithm: algorithm === 'rhythm' ? algorithm : ('music' as const),
    };
    const {
      planes: [y],
      map,
    } = await retime([x], rate, effect, span, tick, init);
    assert.equal(y.length, stretchFrames(opt, x.length));
    assert.equal(map.at(-1).y, y.length / rate);
    assert.ok(y.every(Number.isFinite));
    near(frequency(y, 0.1, 0.45), effect.preserve ? 440 : 880, 4);
    near(frequency(y, 1.2, 1.5), effect.preserve ? 440 : 220, 4);
    const reader = await timeReader(PcmAudio.fromChannels([x], rate), effect, span, init);
    assert.deepEqual(reader.map, map);
    assert.equal(reader.size, y.length);
    if (!effect.preserve) assert.deepEqual(reader.read(32123, 12000)[0], y.slice(32123, 44123));
  }
});
