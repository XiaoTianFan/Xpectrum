import { useAppStore, type AudioHistoryState } from '../../store';
import { PcmAudio } from './pcm';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  matchedGain,
  trackCorrection,
  mixChannels,
  defaultMixing,
  editorDuration,
  mixTimeScale,
} from '../processors/mixing';
import { defaultDeplosive, deplosive } from '../processors/deplosive';

const rate = 48000;
const rms = (x: Float32Array) => Math.sqrt(x.reduce((sum, v) => sum + v * v, 0) / x.length);
const close = (x: number, y: number, tolerance = 1e-6) => assert.ok(Math.abs(x - y) < tolerance, x + ' vs ' + y);
const tone = (hz: number, t: number) => Math.sin(2 * Math.PI * hz * t);
const noop = () => {};

test('signed delay keeps the head at sample zero and retains every sample of both channels', () => {
  const a = Float32Array.of(1, 2, 3, 4);
  for (const delay of [-2, 2, 0, 12]) {
    const mixed = mixChannels([a.slice(), a.slice()], rate, { ...defaultMixing, delay }).planes;
    const pad = new Float32Array(Math.abs(delay));
    const shifted = Float32Array.of(...pad, ...a);
    const fixed = Float32Array.of(...a, ...pad);
    assert.deepEqual(mixed, delay < 0 ? [shifted, fixed] : [fixed, shifted]);
  }
  const mono = mixChannels([a.slice()], rate, { ...defaultMixing, invertLeft: true }).planes;
  assert.deepEqual(mono, [a.map((v) => -v), a]);
});

test('mid and side trims affect only their own component after channel inversion', () => {
  const x = Float32Array.of(0.3, 0.1, 0.5),
    y = Float32Array.of(-0.4, -0.1, 0.5);
  const [l, r] = mixChannels([x.slice(), y.slice()], rate, {
    ...defaultMixing,
    invertRight: true,
    mid: 20 * Math.log10(2),
    side: 20 * Math.log10(0.25),
  }).planes;
  for (let i = 0; i < x.length; i++) {
    close(l[i] + r[i], (x[i] - y[i]) * 2);
    close(l[i] - r[i], (x[i] + y[i]) * 0.25);
  }
});

test('track RMS matching precedes manual trim and leaves a silent channel alone', () => {
  const x = Float32Array.from({ length: rate }, (_, i) => tone(400, i / rate));
  const opt = { ...defaultMixing, match: 'track' as const };
  const [l, r] = mixChannels([x.slice(), x.map((v) => v * 0.25)], rate, { ...opt, right: 20 * Math.log10(2) }).planes;
  close(rms(l), rms(x) * 0.25);
  close(rms(r), rms(x) * 0.5);
  for (const match of ['track', 'adaptive'] as const) {
    const zero = new Float32Array(rate);
    assert.deepEqual(mixChannels([x.slice(), zero], rate, { ...opt, match }).planes, [x, zero]);
  }
});

test('track slider offsets equal the rendered correction and never accumulate across trims', () => {
  for (const ratio of [0, 0.0001, 0.25, 1, 1.75, 100]) {
    const input = [Float32Array.of(0.2, -0.2), Float32Array.of(0.2 * ratio, -0.2 * ratio)];
    const delta = trackCorrection(input);
    assert.ok(Math.abs(delta) <= 18);
    const opt = { ...defaultMixing, match: 'track' as const, left: -2, right: 1 };
    const { planes } = mixChannels(
      input.map((x) => x.slice()),
      rate,
      opt,
      undefined,
      delta,
    );
    for (const [i, c] of (['left', 'right'] as const).entries()) {
      const shown = matchedGain(delta, c) + opt[c];
      close(planes[i][0], input[i][0] * 10 ** (shown / 20));
    }
  }
});

test('adaptive matching follows a reversal without sudden level steps', () => {
  const n = rate * 10;
  const x = Float32Array.from({ length: n }, (_, i) => (i < n / 2 ? 1 : 0.25));
  const y = x.map((v) => 1.25 - v);
  mixChannels([x, y], rate, { ...defaultMixing, match: 'adaptive' });
  close(x[rate], y[rate], 1e-4);
  close(x[n - rate], y[n - rate], 1e-4);
  for (let i = 1; i < n; i++)
    if (i !== n / 2) {
      if (Math.abs(x[i] - x[i - 1]) > 0.001 || Math.abs(y[i] - y[i - 1]) > 0.001)
        assert.fail('discontinuous correction');
    }
});

for (const sr of [8000, 44100, 48000, 96000]) {
  test(
    'De-plosive at ' + sr + ' attenuates a local thump and preserves overlapping treble and the other channel',
    () => {
      const voice = Float32Array.from({ length: sr }, (_, i) => 0.075 * tone(1200, i / sr));
      const burst = voice.map((_, i) => 0.65 * tone(60, i / sr) * Math.exp(-(((i / sr - 0.5) / 0.032) ** 2)));
      const left = voice.map((v, i) => v + burst[i]),
        right = voice.map((v, i) => v + 0.16 * tone(80, i / sr));
      const untouched = right.slice();
      const { trace } = deplosive([left, right], sr, defaultDeplosive, noop);
      assert.ok(Math.max(...trace.values) > 15);
      assert.ok(!trace.right.some(Boolean));
      assert.deepEqual(untouched, right);
      assert.ok(rms(left.map((v, i) => v - voice[i])) < 0.22 * rms(burst));
      assert.deepEqual(left.subarray(0, sr * 0.25), voice.subarray(0, sr * 0.25));
      close(left.reduce((sum, v, i) => sum + v * voice[i], 0) / sr, rms(voice) ** 2, 0.00001);
    },
  );
}

test('stress bypass, frequency limit and sensitivity independently control detection and reduction', () => {
  const testPop = (frequency: number, stress: number, sensitivity: number) => {
    const x = Float32Array.from(
      { length: rate },
      (_, i) => 0.4 * tone(140, i / rate) * Math.exp(-(((i / rate - 0.4) / 0.025) ** 2)) + 0.04 * tone(50, i / rate),
    );
    const original = x.slice();
    const { trace } = deplosive([x], rate, { ...defaultDeplosive, frequency, stress, sensitivity }, noop);
    if (!stress) assert.deepEqual(x, original);
    return Math.max(...trace.values);
  };
  assert.equal(testPop(250, 0, 90), 0);
  assert.equal(testPop(50, 100, 50), 0);
  assert.ok(testPop(250, 100, 95) > testPop(250, 100, 5));
  assert.ok(testPop(250, 100, 95) > testPop(250, 50, 95));
});

test('a short sustained bass note has no missing-context pop in its center', () => {
  for (const seconds of [0.02, 0.1, 0.18, 0.25, 1]) {
    const dry = Float32Array.from({ length: Math.round(rate * seconds) }, (_, i) => 0.2 * tone(60, i / rate));
    const wet = dry.slice();
    const { trace } = deplosive([wet], rate, defaultDeplosive, noop);
    assert.ok(!trace.values.some(Boolean));
    assert.deepEqual(wet, dry);
  }
});

test('delay retains both tails through Mid/Side processing and mono expansion', () => {
  const x = Float32Array.of(1, 2);
  const { planes } = mixChannels([x], rate, { ...defaultMixing, delay: -1 });
  assert.deepEqual(planes, [Float32Array.of(0, 1, 2), Float32Array.of(1, 2, 0)]);
  const wet = mixChannels([x, x.slice()], rate, { ...defaultMixing, delay: 1, mid: 20 * Math.log10(2) });
  assert.deepEqual(wet.planes, [Float32Array.of(1.5, 3.5, 1), Float32Array.of(0.5, 2.5, 3)]);
});

test('preview, apply, undo and redo preserve absolute cursor and selection times for both delay directions', () => {
  const state = useAppStore.getState;
  const revision = (size: number) =>
    ({
      audioBuffer: PcmAudio.fromChannels([new Float32Array(size)], rate),
      duration: size / rate,
      sampleRate: rate,
    }) as AudioHistoryState;
  for (const delay of [-4800, 4800])
    for (const listen of [false, true]) {
      const dry = revision(rate),
        wet = revision(rate + Math.abs(delay));
      state().loadAudioDocument(dry);
      state().replaceSelections({ id: 'a', type: 'time', startX: 0.25, endX: 0.75, startY: 0, endY: 1 });
      const effect = { ...defaultMixing, delay };
      state().setMonitor({ kind: 'rendered', effect, buffer: wet.audioBuffer, peak: 0, listen });
      close(mixTimeScale(state()), listen ? 1 / 1.1 : 1);
      state().setPlayheadProgress(50 / editorDuration(state()));
      state().pushAudioHistory(
        { ...wet, operation: { type: 'mixing', id: 'test', createdAt: 1, effect } },
        { preserveSelections: true },
      );
      const check = (duration: number) => {
        close(editorDuration(state()), duration);
        close(state().playheadProgress * duration, 50);
        close(state().selections[0].startX * duration, 0.25);
        close(state().selections[0].endX * duration, 0.75);
      };
      check(1.1);
      state().undo();
      check(1);
      state().redo();
      check(1.1);
    }
});

test('De-plosive spares a kick pattern while reducing a different, isolated mic pop', () => {
  const music = Float32Array.from({ length: rate * 5 }, (_, i) => {
    const t = i / rate;
    const u = (t % 0.47) - 0.2;
    return 0.045 * tone(440, t) + 0.38 * tone(88 - 64 * u, u) * Math.exp(-((u / 0.044) ** 2));
  });
  const pop = music.map((_, i) => 0.56 * tone(36, i / rate) * Math.exp(-(((i / rate - 3.234) / 0.033) ** 2)));
  const dry = music.slice();
  const wet = music.map((v, i) => v + pop[i]);
  const { trace } = deplosive([dry, wet], rate, defaultDeplosive, noop);
  assert.deepEqual(dry, music);
  assert.ok(!trace.values.some(Boolean));
  assert.ok(trace.right.some((v) => v > 14));
  assert.ok(rms(wet.map((v, i) => v - music[i])) < 0.2 * rms(pop));
  assert.deepEqual(wet.subarray(0, rate * 3), music.subarray(0, rate * 3));
  assert.deepEqual(wet.subarray(Math.floor(3.5 * rate)), music.subarray(Math.floor(3.5 * rate)));
});

test('De-plosive recognizes a changing kick pitch from the repeated upper attack', () => {
  const frequencies = [67, 53, 48, 71, 52, 65, 63, 55, 57];
  const music = new Float32Array(rate * 5);
  for (const [j, hz] of frequencies.entries()) {
    const start = Math.round(rate * (0.25 + 0.47 * j));
    for (let i = 0; i < rate * 0.225; i++) {
      const t = i / rate;
      const f = 2 * Math.PI * t * (hz + 52 * Math.exp(-82 * t));
      const body = Math.sin(f) + 0.4 * Math.sin(1.82 * f) + 0.19 * Math.sin(2 * f);
      const attack = Math.cos(2 * Math.PI * 1750 * t) + 0.25 * Math.cos(2 * Math.PI * 3150 * t);
      music[start + i] = 0.42 * body * Math.exp(-26 * t) + 0.21 * attack * Math.exp(-160 * t);
    }
  }
  const bump = music.map((_, i) => 0.49 * Math.sin((182 * i) / rate) * Math.exp(-(((i / rate - 3.31) / 0.029) ** 2)));
  const dry = music.slice();
  const wet = music.map((v, i) => v + bump[i]);
  const { trace } = deplosive([dry, wet], rate, defaultDeplosive, noop);
  assert.deepEqual(dry, music);
  assert.ok(!trace.values.some(Boolean));
  assert.ok(rms(wet.map((v, i) => v - music[i])) < 0.2 * rms(bump));
});

test('adaptive matching ignores isolated hits and releases across genuinely one-sided audio', () => {
  const input = new Float32Array(rate * 4).fill(0.015);
  const settings = { ...defaultMixing, match: 'adaptive' as const };
  const bed = input.map((v) => 0.5 * v);
  const hit = bed.slice();
  hit.fill(0.85, rate, rate + Math.round(0.22 * rate));
  const [l, r] = mixChannels([input.slice(), hit.slice()], rate, settings).planes;
  assert.ok(l.every((v, j) => Math.abs(v - bed[j]) < 1e-7));
  assert.deepEqual(r, hit);
  const drop = bed.slice();
  drop.fill(0, 2 * rate);
  const [active] = mixChannels([input.slice(), drop], rate, settings).planes;
  close(active[rate], bed[rate]);
  close(active[3 * rate], input[3 * rate]);
  const hiss = input.map((_, j) => 1e-4 * tone(542, j / rate));
  assert.deepEqual(mixChannels([input.slice(), hiss.slice()], rate, settings).planes, [input, hiss]);
});

test('adaptive matching follows slow gain drift without boosting, including a partial last hop', () => {
  for (const fs of [8000, 44100, 96000]) {
    const a = new Float32Array(fs * 5 + 71).fill(0.12);
    const b = a.map((v, j) => -v * 10 ** (0.5 * Math.sin((Math.PI * j) / (fs * 3))));
    const [left, right] = mixChannels([a.slice(), b.slice()], fs, { ...defaultMixing, match: 'adaptive' }).planes;
    let total = 0;
    for (let i = 0; i < left.length; i++) {
      assert.ok(left[i] > 0 && left[i] <= a[i] && right[i] < 0 && right[i] >= b[i]);
      total += (20 * Math.log10(-left[i] / right[i])) ** 2;
    }
    assert.ok(Math.sqrt(total / a.length) < 0.24);
  }
});

test('adaptive gain and trims precede the sample delay and the mid/side matrix', () => {
  const x = Float32Array.of(0.125, 0.25, 0.125, 0.25, 0.125),
    y = x.map((v) => v * 2);
  for (const delay of [0, 3, -8]) {
    const opts = { ...defaultMixing, delay, invertLeft: true, left: 3, side: -4, mid: 4 };
    const expected = mixChannels([x.slice(), x.slice()], rate, opts).planes;
    const actual = mixChannels([x.slice(), y.slice()], rate, { ...opts, match: 'adaptive' }).planes;
    for (const [c, channel] of expected.entries()) channel.forEach((v, j) => close(actual[c][j], v));
  }
});

test('both faders can reach +18 dB without exposing a larger trim on bypass or a new source', () => {
  const settings = { ...defaultMixing, left: 30, right: 18 };
  const source = () => [Float32Array.of(0.012), Float32Array.of(0.003)];
  for (const delta of [-12, 0, 8]) {
    const { planes } = mixChannels(source(), rate, { ...settings, match: 'track' }, undefined, delta);
    close(planes[0][0], 0.012 * 10 ** 0.9);
    close(planes[1][0], 0.003 * 10 ** ((18 - Math.max(0, delta)) / 20));
  }
  const { planes } = mixChannels(source(), rate, settings);
  close(planes[0][0], 0.012 * 10 ** 0.9);
});
