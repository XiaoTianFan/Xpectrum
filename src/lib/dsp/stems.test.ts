import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PcmAudio, PAGE_SIZE } from './pcm';
import { estimated, amplitudes, flatMix, mixReader, previewMix, renderMix, type Separation } from '../stems/mix';
import { inferSegment, type Infer } from '../stems/network';
import { converters, joinSegment, segments, HOP } from '../stems/segments';

const modes = ['umx', 'scnet'] as const;
const tone = (length: number, frequency = 440, rate = 44100) =>
  Float32Array.from({ length }, (_, i) => 0.6 * Math.sin((2 * Math.PI * frequency * i) / rate));
const worst = (x: Float32Array, target: Float32Array, edge = 0) => {
  let delta = 0;
  assert.equal(x.length, target.length);
  for (let i = edge; i < x.length - edge; i++) delta = Math.max(delta, Math.abs(x[i] - target[i]));
  return delta;
};

test('the model transforms round-trip stereo, mono and anti-phase without a gain or timing change', async () => {
  const a = tone(HOP * 12, 44100 / 64),
    b = tone(HOP * 12, 44100 / 16);
  for (const model of modes)
    for (const channels of [[a], [a, b], [a, a.map((v) => -v)]]) {
      // A model that assigns all the energy to drums isolates the transform,
      // soft masking, covariance inverse, window and synthesis conventions.
      const identity: Infer = async (input) => {
        if (model === 'scnet') {
          const out = new Float32Array(input.length * 4);
          out.set(input);
          return [out];
        }
        return [input, ...Array.from({ length: 3 }, () => new Float32Array(input.length))];
      };
      const stems = await inferSegment(channels, model, identity);
      assert.equal(stems.length, channels.length * 3);
      for (const [c, x] of channels.entries()) {
        const error = worst(x, stems[c]);
        assert.ok(error < 0.00001, model + ' error ' + error);
      }
      for (const y of stems.slice(channels.length)) assert.ok(y.every((v) => Math.abs(v) < 1e-6));
    }
});

test('skip silence and keep separate transferable planes for each estimate', async () => {
  for (const mode of modes) {
    const y = await inferSegment([new Float32Array(HOP * 8), new Float32Array(HOP * 8)], mode, async () =>
      assert.fail(),
    );
    assert.equal(y.length, 6);
    assert.equal(new Set(y.map((x) => x.buffer)).size, 6);
    assert.ok(y.every((x) => x.every((v) => v === 0)));
  }
});

test('model windows cover the entire native clock with complementary fades, including partial tails', () => {
  for (const rate of [8000, 11025, 22050, 44100, 48000, 88200, 96000, 192000])
    for (const model of modes) {
      for (const length of [1, rate + 3, rate * 19 + 9, rate * 60 * 6 + 15]) {
        const jobs = segments(length, rate, model);
        assert.equal(jobs[0].from, 0);
        assert.equal(jobs.at(-1).to, length);
        for (const [i, j] of jobs.entries()) {
          assert.equal(j.from + j.fade, i === 0 ? 0 : jobs[i - 1].to);
          assert.ok(j.to > j.from + j.fade - 1);
          assert.ok(j.end <= length && j.start >= 0 && j.start < j.end);
          assert.equal(j.size, (j.frames - 1) * HOP);
        }
      }
    }
});

test('converter uses the same clock across segment boundaries and preserves native length', () => {
  for (const rate of [8000, 44100, 48000, 96000, 192000]) {
    const convert = converters(rate);
    for (const n of [1, Math.ceil(rate * 4.4) + 1]) {
      const x = tone(n, 613, rate);
      x[0] = 0.8;
      const output = new Float32Array(n);
      for (const job of segments(n, rate, 'scnet')) {
        const src = convert.read([x.subarray(job.start, job.end)], job);
        assert.equal(src[0].length, job.size);
        const result = convert.write(src, job);
        assert.equal(result[0].length, job.to - job.from);
        joinSegment([output], result, job);
      }
      assert.ok(output.every(Number.isFinite) && output.some((v) => v !== 0));
      if (n > 1) {
        const error = worst(output, x, Math.ceil(rate * 0.01));
        assert.ok(error < 0.001, rate + ' Hz clock error ' + error);
      }
    }
  }
});

test('gain, mute, multiple solos and Other agree for streamed previews, applied mixes and isolated tabs', async () => {
  const n = PAGE_SIZE * 2 + 23;
  for (const count of [1, 2]) {
    const audio = (hz: number) =>
      PcmAudio.fromChannels(
        Array.from({ length: count }, (_, i) => tone(n, hz + i * 20)),
        48000,
      );
    const source = audio(350);
    const stems: Separation = { model: 'umx', tracks: estimated.map((k) => audio(580 + 113 * k)) };
    const mix = flatMix();
    const render = (gains: number[]) => renderMix(source, stems, gains, new AbortController().signal, () => {});
    assert.equal((await render(amplitudes(mix))).buffer, source);
    const tabs = await Promise.all([0, 1, 2, 3].map((s) => render([0, 1, 2, 3].map((i) => +(s === i)))));
    assert.equal(tabs[3].buffer, stems.tracks[2]);
    for (let c = 0; c < count; c++) {
      const initial = source.read(c),
        sum = new Float32Array(n);
      for (const tab of tabs) {
        const samples = tab.buffer.read(c);
        for (let i = 0; i < n; i++) sum[i] += samples[i];
      }
      assert.ok(worst(initial, sum) < 5e-7);
    }
    mix.solo = [true, false, true, true];
    mix.mute[0] = true;
    mix.gains = [-2, 0, -6, 12];
    const gains = amplitudes(mix);
    assert.deepEqual(gains, [0, 0, 10 ** (-6 / 20), 10 ** (12 / 20)]);
    const preview = previewMix(source, stems, mix);
    const result = await render(gains);
    assert.ok(result.peak > 1 && result.overs > 0);
    for (let c = 0; c < count; c++) {
      assert.deepEqual(preview.read(c), result.buffer.read(c));
      const a = tabs[2].buffer.read(c),
        b = tabs[3].buffer.read(c);
      const expected = a.map((x, i) => gains[2] * x + gains[3] * b[i]);
      assert.ok(worst(result.buffer.read(c), expected) < 5e-7);
      const from = PAGE_SIZE - 4;
      assert.deepEqual(mixReader(source, stems, gains)(from, 17)[c], preview.read(c, from, 17));
    }
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(
      renderMix(source, stems, gains, controller.signal, () => {}),
      { name: 'AbortError' },
    );
  }
});
