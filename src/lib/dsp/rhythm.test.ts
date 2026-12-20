import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createStretch } from '../../../dsp/stretch.mjs';
import { PcmAudio } from './pcm';
import { toolsFor } from '../processors/model';
import { alignedStream, retime, timeReader } from '../processors/retime';
import { mapTime, type Stretch } from '../processors/warp';
import { attacks } from '../processors/attacks';

const full = (x: Float32Array[]) => ({ start: 0, end: x[0].length });
const options = (sr: number, changes: Partial<Stretch>): Stretch => ({
  ...toolsFor(sr).stretch,
  algorithm: 'rhythm',
  ...changes,
});
const render = (x: Float32Array[], rate: number, settings: Partial<Stretch>) =>
  retime(x, rate, options(rate, settings), full(x), () => {}, createStretch);

test('Rhythm maps each stereo attack exactly once, including close rolls and page boundaries', async () => {
  for (const rate of [44100, 48000]) {
    const samples = Array.from({ length: 2 }, () => new Float32Array(rate * 2));
    const hits = [
      0.008,
      0.1,
      0.179,
      0.256,
      0.374,
      0.5,
      0.512 + 0.017,
      0.669,
      0.886,
      1,
      ...Array.from({ length: 34 }, (_, j) => 1.134 + j * 0.02 + Math.sin(j) * 0.00052),
      1.992,
    ].map((x) => Math.round(x * rate));
    hits.forEach((k, i) => {
      samples[0][k] = i % 2;
      samples[1][k] = -0.75;
    });
    for (const settings of [
      ...[25, 50, 75, 90, 120, 125, 150, 200, 300, 400].map((percent) => ({ percent })),
      {
        mode: 'curve' as const,
        curve: [
          { x: 0, y: -1 },
          { x: 0.41, y: 0.88 },
          { x: 0.84, y: -0.26 },
          { x: 1, y: 0.82 },
        ],
      },
    ]) {
      const { planes, map } = await render(samples, rate, settings);
      for (let c = 0; c < 2; c++) {
        const expected = new Float32Array(planes[c].length);
        for (const k of hits) expected[Math.round(mapTime(map, k / rate) * rate)] = samples[c][k];
        const bad = planes[c].findIndex((v, j) => v !== expected[j]);
        assert.equal(bad, -1, `${rate} ${JSON.stringify(settings)} channel ${c} at ${bad}`);
      }
    }
  }
});

test('Rhythm preserves tuning from bass to treble and phase between channels', async () => {
  const rate = 48000;
  for (const [hz, percent] of [
    [32, 125],
    [55, 75],
    [221, 132],
    [981, 157],
    [16063, 85],
  ]) {
    const tone = Float32Array.from({ length: rate * 2 }, (_, i) => Math.sin((i * 2 * Math.PI * hz) / rate + 0.43));
    const {
      planes: [l, r],
    } = await render([tone, tone.map((v) => -0.5 * v)], rate, { percent });
    assert.equal(
      l.findIndex((v, j) => v !== -2 * r[j]),
      -1,
    );
    // Compare phase over an exact second, independent of the initial phase.
    const phasor = (start: number) => {
      let a = 0,
        b = 0;
      for (let j = 0; j < rate * 0.25; j++) {
        const k = j + start;
        const v = l[k] * (1 - Math.cos((2 * Math.PI * j) / (rate * 0.25)));
        a += v * Math.cos((2 * Math.PI * hz * k) / rate);
        b += v * Math.sin((2 * Math.PI * hz * k) / rate);
      }
      assert.ok(Math.abs((Math.hypot(a, b) * 8) / rate - 1) < 0.01, `${hz} Hz level`);
      return Math.atan2(b, a);
    };
    const phase = phasor(rate * 1.125) - phasor(rate * 0.125);
    const delta = Math.atan2(Math.sin(phase), Math.cos(phase)) / (2 * Math.PI);
    assert.ok(Math.abs(1200 * Math.log2(1 + delta / hz)) < 0.15, `${hz} Hz drifted ${delta} Hz`);
  }
});

test('Rhythm and Match Recordings use the same samples across arbitrary playback page sizes', async () => {
  for (const rate of [8000, 11025, 44100, 48000, 96000, 192000]) {
    const x = Array.from({ length: 3 }, (_, c) =>
      Float32Array.from(
        { length: rate * 0.49 },
        (_, j) =>
          0.6 * Math.cos(j * 0.235 + c) +
          0.35 * Math.sin(0.171 * j * (c + 1)) +
          (j % Math.round(rate * 0.081) === 131 ? 0.4 : 0),
      ),
    );
    const audio = PcmAudio.fromChannels(x, rate);
    const opt = options(rate, {
      percent: 143,
      mode: 'curve',
      curve: [
        { x: 0, y: -0.7 },
        { x: 0.53, y: 0.86 },
        { x: 1, y: -0.02 },
      ],
    });
    const a = await render(x, rate, opt),
      b = await timeReader(audio, opt, full(x), () => createStretch(true));
    const match = alignedStream(audio, a.map);
    for (let t = 0; t < b.size; ) {
      const count = Math.min(1831, b.size - t);
      const page = b.read(t, count);
      for (let c = 0; c < 3; c++) {
        const expected = a.planes[c].subarray(t, t + count);
        assert.equal(
          page[c].findIndex((v, i) => v !== expected[i]),
          -1,
        );
        assert.equal(
          match.read(c, t, count).findIndex((v, i) => v !== expected[i]),
          -1,
        );
      }
      t += count;
    }
  }
});

test('Rhythm returns the original samples between untouched pins after a stretch', async () => {
  const rate = 48000;
  const x = Float32Array.from({ length: rate * 2 }, (_, i) => Math.sin(0.412 * i) * Math.cos(i * 0.31));
  const {
    planes: [y],
  } = await render([x], rate, {
    pins: [
      { x: 0, y: 0 },
      { x: 0.2, y: 0.3 },
      { x: 0.67, y: 0.77 },
      { x: 1, y: 1 },
    ],
  });
  const offset = rate * 0.2;
  for (let j = Math.round(rate * 0.57); j < rate * 1.19; j++) assert.equal(y[j + offset], x[j]);
});

test('A Rhythm seek analyzes bounded nearby pages and supports sub-window sources', async () => {
  const rate = 48000;
  let read = 0;
  const src = PcmAudio.stream(rate, 1, rate * 7200, 4096, (start, n) => {
    read += n;
    return [Float32Array.from({ length: n }, (_, j) => Math.sin((j + start) * 0.073))];
  });
  const reader = await timeReader(src, options(rate, { percent: 25 }), { start: 0, end: src.length }, createStretch);
  assert.ok(reader.read(rate * 1300, 4096)[0].every(Number.isFinite));
  assert.ok(read < rate * 2, `read ${read} samples`);
  for (const n of [1, 2, 11, 33, 99, 113, 801]) {
    const {
      planes: [y],
    } = await render([Float32Array.from({ length: n }, () => 0.125)], rate, { percent: 400 });
    assert.ok(
      y.every((v) => v === 0.125),
      `${n} samples`,
    );
  }
});

test('Rhythm keeps source attacks across pin changes and analyzes new audio after an edit', (t) => {
  const rate = 44100;
  const x = new Float32Array(rate * 2);
  const hit = Math.round(rate * 0.78);
  x[hit] = 1;
  const audio = PcmAudio.fromChannels([x], rate);
  const copy = t.mock.method(audio, 'copyTo');
  const events = (src: PcmAudio, duration: number) =>
    attacks(src)(
      [
        { x: 0, y: 0 },
        { x: 2, y: duration },
      ],
      0,
      x.length,
    );
  assert.ok(events(audio, 2).some((a) => a.sample === hit && a.time === hit));
  const reads = copy.mock.callCount();
  assert.ok(reads > 0);
  assert.ok(events(audio, 3).some((a) => a.sample === hit && a.time === Math.round(hit * 1.5)));
  assert.equal(copy.mock.callCount(), reads);
  const edited = audio.withPatches([{ start: hit, samples: [new Float32Array(1)] }]);
  assert.deepEqual(events(edited, 3), [
    { sample: 0, time: 0 },
    { sample: x.length, time: 3 * rate },
  ]);
});
