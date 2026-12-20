import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mixChannels, defaultMixing } from '../processors/mixing';
import { defaultDeplosive, deplosive } from '../processors/deplosive';

const rate = 48000;
const rms = (x: Float32Array) => Math.sqrt(x.reduce((sum, v) => sum + v * v, 0) / x.length);
const close = (x: number, y: number, tolerance = 1e-6) => assert.ok(Math.abs(x - y) < tolerance, x + ' vs ' + y);
const tone = (hz: number, t: number) => Math.sin(2 * Math.PI * hz * t);
const noop = () => {};

test('signed interchannel delay pads the delayed channel only and never wraps its tail', () => {
  const a = Float32Array.of(1, 2, 3, 4);
  for (const delay of [-2, 2, 0, 12]) {
    const mixed = mixChannels([a.slice(), a.slice()], rate, { ...defaultMixing, delay }).planes;
    const shifted = Float32Array.from(a, (_, i) => a[i - Math.abs(delay)] ?? 0);
    assert.deepEqual(mixed, delay < 0 ? [shifted, a] : [a, shifted]);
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
