import { test } from 'node:test';
import assert from 'node:assert/strict';
import { probe, roundTrip } from './latency';
import { calibrated, correction, describe, devices } from './devices';

function response(rate: number, first: number, second = first) {
  const { lead, signal, period, frames } = probe(rate);
  const data = Float32Array.from({ length: frames }, (_, j) => 0.0005 * Math.sin(j * 0.071));
  for (const offset of [lead + first, lead + period + second]) {
    for (let j = 1; j < signal.length; j++) data[offset + j] -= 0.18 * (signal[j] + 0.18 * signal[j - 1]);
  }
  return data;
}
test('loopback measures a quiet, filtered, polarity-inverted return in frames', () => {
  for (const rate of [8000, 44100, 48000, 88200, 96000]) {
    for (const offset of [0, 771, Math.floor(0.5 * rate)]) {
      assert.equal(roundTrip(rate, response(rate, offset)), offset);
    }
  }
});
test('loopback declines silence, unrelated tones and unstable round trips', () => {
  const rate = 48000;
  assert.throws(() => roundTrip(rate, new Float32Array(probe(rate).frames)), /No clear/);
  assert.throws(() => roundTrip(rate, new Float32Array(probe(rate).frames).fill(0.03)), /No clear/);
  assert.throws(() => roundTrip(rate, response(rate, 250, 950)), /Inconsistent/);
});
test('the loopback rejects ambiguous returns and tolerates DC offset and strong mains hum', () => {
  for (const rate of [8000, 44100, 48000, 96000]) {
    const { signal, period, frames, lead } = probe(rate);
    const offset = Math.round(rate * 0.00893);
    const data = new Float32Array(frames);
    data.set(signal, lead + offset);
    data.set(signal, lead + offset + period);
    const noisy = data.map((x, i) => x * 0.17 + 0.02 + 0.015 * Math.cos((2 * Math.PI * 60 * i) / rate));
    const two = data.map((x, i) => x + (data[i - 180] || 0));
    assert.equal(roundTrip(rate, noisy), offset);
    assert.throws(() => roundTrip(rate, two), /No clear/);
    const oneOnly = data.slice();
    oneOnly.fill(0, lead + period);
    assert.throws(() => roundTrip(rate, oneOnly), /No clear/);
  }
});

test('identically named devices, changed output or buffer size invalidate the measured delay', () => {
  const route = (deviceId: string, sinkId = 'speakers', baseLatency = 0.01) =>
    describe(
      { sampleRate: 48000, baseLatency, sinkId, destination: { maxChannelCount: 2 } } as unknown as AudioContext,
      { label: 'USB', getSettings: () => ({ deviceId, sampleRate: 48000 }) } as unknown as MediaStreamTrack,
    );
  const first = route('mic-A');
  const io = {
    ...devices(),
    loopback: { frames: 731, rate: first.rate, label: first.label, timingKey: first.timingKey },
  };
  assert.ok(calibrated(io, route('mic-A')));
  assert.equal(correction(io, route('mic-A'), true), 731);
  assert.equal(correction(io, route('mic-B'), true), 480);
  assert.equal(correction(io, route('mic-A', 'phones'), true), 480);
  assert.equal(correction(io, route('mic-A', 'speakers', 0.02), true), 960);
  assert.equal(correction({ ...io, offsetMs: -0.5 / 48 }, first, false), -1);
});
test('measured compensation supersedes the browser estimate only on the calibrated device', () => {
  const io = { ...devices(), loopback: { frames: 736, rate: 48000, label: 'USB' }, offsetMs: 1 };
  const info = { rate: 48000, maxOutput: 2, output: 0.01, label: 'USB' };
  assert.equal(correction(io, info, true), 784);
  assert.equal(correction(io, { ...info, label: 'Built-in' }, true), 528);
  assert.equal(correction(io, info, false), 48);
});

test('playback stats are optional output diagnostics and never feed the take alignment calculation', async () => {
  const { outputReport } = await import('./devices');
  const report = (stats: unknown) =>
    outputReport(
      { currentTime: 1, sampleRate: 44100, playbackStats: stats } as unknown as AudioContext,
      'interactive',
      true,
    );
  assert.equal(report(undefined), undefined);
  assert.equal(report({ underrunEvents: NaN }), undefined);
  assert.equal(
    outputReport(
      {
        get playbackStats() {
          throw new Error('unsupported');
        },
      } as unknown as AudioContext,
      'balanced',
      false,
    ),
    undefined,
  );
  assert.deepEqual(report({ underrunEvents: 2, underrunDuration: 0.021, averageLatency: 0.032 }), {
    recording: true,
    rate: 44100,
    latency: 'interactive',
    underruns: 2,
    duration: 0.021,
    average: 0.032,
  });
});
