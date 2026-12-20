import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { acceleration, prepareLite, recurrentEngine } from '../stems/recurrent';
import { preserveImage } from '../stems/coherence';
import { stemOutput, transferablePieces } from '../stems/output';
import assert from 'node:assert/strict';
import { PcmAudio, PAGE_SIZE } from './pcm';
import { cachedLevels } from './sampleLevels';
import { estimated, amplitudes, flatMix, mixReader, previewMix, renderMix, type Separation } from '../stems/mix';
import { inferSegment, refine, transform } from './stemReference';
import { calibration, inferFast, type Infer } from '../stems/network';
import { BINS, converters, joinSegment, segments, HOP, nativeHop } from '../stems/segments';

const modes = ['umx', 'scnet'] as const;
const tone = (length: number, frequency = 440, rate = 44100) =>
  Float32Array.from({ length }, (_, i) => 0.6 * Math.sin((2 * Math.PI * frequency * i) / rate));
const worst = (x: Float32Array, target: Float32Array, edge = 0) => {
  let delta = 0;
  assert.equal(x.length, target.length);
  for (let i = edge; i < x.length - edge; i++) delta = Math.max(delta, Math.abs(x[i] - target[i]));
  return delta;
};

test('the reference transforms round-trip stereo, mono and anti-phase without a gain or timing change', async () => {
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
  const dsp = acceleration(await recurrentEngine(wasm));
  for (const mode of modes) {
    const channels = [new Float32Array(HOP * 8), new Float32Array(HOP * 8)];
    const fail = async (): Promise<never> => assert.fail();
    const y = mode === 'umx' ? await inferFast(channels, fail, dsp) : await inferSegment(channels, mode, fail);
    assert.equal(y.length, 6);
    assert.equal(new Set(y.map((x) => x.buffer)).size, 6);
    assert.ok(y.every((x) => x.every((v) => v === 0)));
  }
});

test('model windows cover the entire native clock with complementary fades, including partial tails', () => {
  for (const rate of [8000, 11025, 22050, 44100, 48000, 88200, 96000, 192000])
    for (const model of [...modes, 'lite'] as const) {
      for (const length of [1, rate + 3, rate * 19 + 9, rate * 60 * 6 + 15]) {
        const jobs = segments(length, rate, model);
        assert.equal(jobs[0].from, 0);
        assert.equal(jobs.at(-1).to, length);
        for (const [i, j] of jobs.entries()) {
          assert.equal(j.from + j.fade, i === 0 ? 0 : jobs[i - 1].to);
          assert.ok(j.to > j.from + j.fade - 1);
          assert.ok(j.end <= length && j.start >= 0 && j.start < j.end);
          assert.equal(j.size, (j.frames - 1) * (model === 'lite' ? nativeHop(rate) : HOP));
        }
      }
    }
});

test('Detail reuses spare window context without adding predictions or shifting the native clock', () => {
  const span = 185 * HOP;
  const stride = 149 * HOP;
  for (const rate of [8000, 44100, 48000, 192000]) {
    const ratio = rate / 44100;
    for (const samples of [span + 12, span + stride - 8, span + stride + 7, 8.5 * 44100, 44100 * 181 + 71]) {
      const length = Math.round(samples * ratio);
      const total = Math.round(length / ratio);
      const jobs = segments(length, rate, 'scnet');
      assert.equal(jobs.length, 1 + Math.ceil((total - span) / stride));
      assert.equal(jobs.at(-1).to, length);
      for (const [i, j] of jobs.entries()) {
        const tail = j.offset + j.size - j.last;
        assert.ok(tail <= 3 * HOP + (jobs.length === 2 ? 36 * HOP : jobs.length));
        if (i) {
          assert.equal(j.from + j.fade, jobs[i - 1].to);
          assert.ok(j.from > jobs[i - 1].from);
        }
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

test('stem differences and nearly cancelling solos round once per output sample', async () => {
  const rate = 48000;
  const n = PAGE_SIZE + 33;
  const channels = Array.from({ length: 4 }, (_, i) => tone(n, 100.1 * (i + 1), rate));
  // In the first sample, subtracting the two much larger estimates in
  // float would erase the small residue that belongs to Other.
  channels[0][0] = 1;
  channels[1][0] = 2 ** -27;
  channels[2][0] = 1;
  channels[3][0] = 0;
  const [original, ...estimates] = channels.map((x) => PcmAudio.fromChannels([x], rate));
  const stems: Separation = { model: 'lite', tracks: estimates };
  for (const gains of [
    [0, 0, 1, 0],
    [0.2, 0.4, 0.6, 0.8],
    [0.25, 0, 0, 0.61],
    [2, 0, 0, 0],
    [1, 2, 1, 0.7],
    [0, 1, 0, 0],
    [1, 1, 1, 1],
    [0, 0, 0, 0],
  ]) {
    const [a, b, c, d] = gains;
    const expected = channels[0].map(
      (v, i) => v * c + channels[1][i] * (a - c) + channels[2][i] * (b - c) + channels[3][i] * (d - c),
    );
    const read = mixReader(original, stems, gains);
    assert.equal(worst(read(0, n)[0], expected), 0);
    assert.equal(worst(read(71, n - 71)[0], expected.subarray(71)), 0);
    const rendered = await renderMix(original, stems, gains, new AbortController().signal, () => {});
    assert.equal(worst(rendered.buffer.read(0), expected), 0);
    const peak = expected.reduce((p, s) => Math.max(p, Math.abs(s)), 0);
    const count = expected.reduce((n, s) => n + Number(Math.abs(s) > 1), 0);
    assert.deepEqual(cachedLevels(rendered.buffer), { peak, count });
    const again = await renderMix(original, stems, gains, new AbortController().signal, () => {});
    assert.equal(again.peak, peak);
    assert.equal(again.overs, count);
  }
  const cancel = new AbortController();
  cancel.abort();
  await assert.rejects(
    renderMix(original, stems, [1, 1, 1, 1], cancel.signal, () => {}),
    { name: 'AbortError' },
  );
});

const wasm = readFileSync(new URL('./separator.wasm', import.meta.url));
test('accelerated Fast analysis and synthesis preserve polarity, level, timing and stereo order', async () => {
  const dsp = acceleration(await recurrentEngine(wasm));
  // Deliberately end between SIMD groups.
  const a = tone(17 * HOP, 625);
  const b = tone(a.length, 4709);
  const identity: Infer = async (x) => [x, ...Array.from({ length: 3 }, () => new Float32Array(x.length))];
  for (const planes of [[a], [a, b], [a, a.map((x) => -x)]]) {
    const stems = await inferFast(planes, identity, dsp);
    assert.equal(stems.length, planes.length * 3);
    for (const [i, x] of planes.entries()) assert.ok(worst(x, stems[i]) < 1e-5);
    for (const y of stems.slice(planes.length)) assert.ok(y.every((v) => Math.abs(v) < 1e-6));
  }
});

test('Fast stereo refinement preserves hard pans and matches the portable solver across block boundaries', async () => {
  const frames = 11;
  const count = frames * BINS;
  const scalar = readFileSync(new URL('./separator-scalar.wasm', import.meta.url));
  let seed = 7;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  const x = Float32Array.from({ length: 4 * count }, (_, j) =>
    (j % count) % frames === (j < 2 * count ? 2 : 3) ? 0 : random() - 0.5,
  );
  const gains = Array.from({ length: 4 }, () =>
    Float32Array.from({ length: 2 * count }, (_, i) => ((i % count) % frames === 1 ? 0 : random() ** 3)),
  );
  const expected = refine(
    x.slice(),
    gains.map((g) => g.slice()),
    frames,
  );
  for (const engine of [wasm, scalar]) {
    const dsp = acceleration(await recurrentEngine(engine));
    const output = dsp.refine(
      x.slice(),
      gains.map((g) => g.slice()),
      frames,
    );
    for (const [c, plane] of output.entries()) {
      assert.equal(worst(plane, expected[c]), 0);
      for (const t of [1, 2 + (c % 2)]) {
        for (let j = t; j < count; j += frames) {
          assert.ok(plane[j] === 0 && plane[j + count] === 0);
        }
      }
    }
  }
});

test('Detail uses a reflected rectangular transform and preserves SCNet training scale and stereo order', async () => {
  const bytes = readFileSync(new URL('./scnet.wasm', import.meta.url));
  const { instance } = await WebAssembly.instantiate(bytes);
  const engine = instance.exports as unknown as {
    memory: WebAssembly.Memory;
    input(length: number): number;
    sc_analyse(channels: number, mean: number, gain: number): number;
  };
  const left = tone(191 * HOP, 900).map((v) => v + 0.2);
  const right = tone(left.length, 1105);
  for (const pair of [[left], [left, right], [left, left.map((v) => -v)]]) {
    const expected = transform(pair, 'scnet');
    const { mean, gain } = calibration(pair, false);
    const length = left.length * pair.length;
    const ptr = engine.input(length);
    const pcm = new Float32Array(engine.memory.buffer, ptr, length);
    pair.forEach((x, c) => pcm.set(x, c * x.length));
    const result = engine.sc_analyse(pair.length, mean, gain);
    const spectrum = new Float32Array(engine.memory.buffer, result, expected.spectrum.length);
    assert.equal(gain, expected.gain);
    const error = worst(spectrum, expected.spectrum);
    assert.ok(error < 0.0001, 'SCNet transform error ' + error);
  }
});

test('accelerated model converters agree with the editor sinc converter at the boundaries and inside a track', async () => {
  const dsp = acceleration(await recurrentEngine(wasm));
  for (const rate of [8000, 11025, 32000, 44100, 48000, 88200, 96000, 192000]) {
    const reference = converters(rate);
    const native = converters(rate, 'umx', dsp);
    for (const length of [1, rate * 6 + 4297]) {
      const job = segments(length, rate, 'umx').at(-1);
      const x = tone(job.end - job.start, 389, rate);
      x[0] = 0.73;
      x[x.length - 1] = -0.45;
      const planes = [x, x.map((v) => -v)];
      const ref = reference.read(planes, job);
      const out = native.read(planes, job);
      const y = reference.write(ref, job);
      const z = native.write(out, job);
      for (const c of [0, 1]) {
        assert.ok(worst(ref[c], out[c]) < 1e-6, rate + ' Hz input resampling');
        assert.ok(worst(y[c], z[c]) < 2e-6, rate + ' Hz output resampling');
      }
    }
  }
});

test('page-based overlap assembly is sample-identical to contiguous raised cosine joins', () => {
  const rate = 48000;
  const length = rate * 16 + 79;
  const input = PcmAudio.fromChannels([tone(length)], rate);
  for (const model of [...modes, 'lite'] as const) {
    const joined = stemOutput(input);
    const expected = estimated.map(() => new Float32Array(length));
    for (const [i, job] of segments(length, rate, model).entries()) {
      const block = estimated.map((s, k) => tone(job.to - job.from, 37 + i * 14 + k * 60));
      joinSegment(expected, block, job);
      const pieces = transferablePieces(block, job);
      const transfer = pieces.flatMap((p) => p.samples.map((x) => x.buffer));
      for (const piece of structuredClone(pieces, { transfer })) joined.append(piece.samples, piece);
    }
    for (const [i, t] of joined.finish(model).tracks.entries()) {
      assert.equal(t.length, length);
      assert.equal(t.planes[0].length, Math.ceil(length / PAGE_SIZE));
      assert.equal(worst(t.read(0), expected[i]), 0);
      // Backing stores must not retain discarded audio or overlap.
      const buffers = new Set(t.planes[0].map((p) => p.buffer));
      assert.equal(
        [...buffers].reduce((n, b) => n + b.byteLength, 0),
        length * 4,
      );
    }
  }
});

test('actual Lite weights run at native rates, with mono, anti-phase, silence and partial end frames', async () => {
  const weights = gunzipSync(readFileSync(new URL('../stems/weights/lite.bin', import.meta.url)));
  for (const rate of [8000, 11025, 32000, 44100, 48000, 88200, 96000, 192000]) {
    const predict = await prepareLite(wasm, weights, rate);
    const convert = converters(rate, 'lite');
    const length = rate + 47;
    const x = tone(length, 155, rate);
    const job = segments(length, rate, 'lite')[0];
    for (const planes of [[x], [x, x.map((v) => -v)], [new Float32Array(length)]]) {
      const stems = convert.write(predict(convert.read(planes, job)), job);
      assert.equal(stems.length, 3 * planes.length);
      assert.equal(new Set(stems.map((x) => x.buffer)).size, stems.length);
      for (const y of stems) {
        assert.equal(y.length, length);
        assert.ok(y.every(Number.isFinite));
        if (planes[0] !== x) assert.ok(y.every((v) => v === 0));
        else assert.ok(y.some((v) => Math.abs(v) > 1e-7));
      }
      if (planes.length === 2)
        for (const k of [0, 2, 4])
          assert.ok(
            worst(
              stems[k],
              stems[k + 1].map((v) => -v),
            ) < 1e-5,
          );
    }
  }
});

test('the compatibility engine matches SIMD Lite on mono and stereo', async () => {
  const scalar = readFileSync(new URL('./separator-scalar.wasm', import.meta.url));
  const weights = gunzipSync(readFileSync(new URL('../stems/weights/lite.bin', import.meta.url)));
  const [native, portable] = await Promise.all([wasm, scalar].map((bytes) => prepareLite(bytes, weights, 44100)));
  for (const planes of [[tone(HOP * 35)], [tone(HOP * 40, 105), tone(HOP * 40, 830)]]) {
    const output = native(planes);
    for (const [i, x] of portable(planes).entries()) assert.equal(worst(x, output[i]), 0);
  }
});

test('all separation modes preserve local mono, polarity, hard pan, arbitrary pan and digital pauses', () => {
  const span = 8000;
  const states = [1, -1, 0, 0.35, null];
  const left = tone(span * states.length + 3);
  const right = left.map((v, i) => v * (states[Math.floor(i / span)] ?? 0));
  left.fill(0, 4 * span);
  // A deliberately biased model with unwanted stereo differences.
  const estimates = Array.from({ length: 6 }, (_, i) => tone(left.length, 200 + i * 50));
  preserveImage([left, right], estimates, 48000);
  for (const [index, pan] of states.entries()) {
    for (let i = index * span + 600; i < (index + 1) * span - 600; i++) {
      for (let j = 0; j < estimates.length; j += 2) {
        const l = estimates[j][i],
          r = estimates[j + 1][i];
        if (pan === null) assert.ok(l === 0 && r === 0);
        else if (pan === 0.35) assert.ok(Math.abs(r - l * pan) < 5e-8);
        else assert.ok(r === l * pan);
      }
    }
  }
  const mono = [tone(left.length, 300)];
  preserveImage([left], mono, 48000);
  assert.equal(worst(mono[0].subarray(0, 4 * span), tone(4 * span, 300)), 0);
  assert.ok(mono[0].subarray(4 * span + 600).every((v) => v === 0));
});

test('quiet independent stereo detail passes through the coherence check unchanged', () => {
  const l = tone(8219, 523.25),
    side = tone(l.length, 1100);
  const r = l.map((v, i) => v + 0.02 * side[i]);
  const planes = [l.slice(), side.slice()];
  preserveImage([l, r], planes, 44100);
  assert.equal(worst(planes[0], l), 0);
  assert.equal(worst(planes[1], side), 0);
});

test('Lite keeps a hard pan inside a stereo section and clears every output on the next silent page', async () => {
  const rate = 48000;
  const weights = gunzipSync(readFileSync(new URL('../stems/weights/lite.bin', import.meta.url)));
  const predict = await prepareLite(wasm, weights, rate, true);
  const n = HOP * 100,
    l = tone(n, 160, rate),
    r = tone(n, 217, rate);
  for (let j = 0; j < n; j++) {
    l[j] += 0.14 * Math.sin(j * j * 0.00007);
    r[j] += 0.17 * Math.cos(j * j * 0.00013);
  }
  r.fill(0, 24 * HOP, 76 * HOP);
  const y = predict([l, r]);
  for (const k of [1, 3, 5]) {
    const silence = y[k].subarray(26 * HOP, 74 * HOP);
    assert.ok(silence.every((v) => Math.abs(v) < 1e-6));
    assert.ok(y[k - 1].subarray(26 * HOP, 74 * HOP).some((v) => Math.abs(v) > 0.001));
  }
  const empty = predict([new Float32Array(n), new Float32Array(n)]);
  assert.ok(empty.every((x) => x.every((v) => v === 0)));
});

test('Lite keeps levels consistent across native bass bin boundaries at 44.1, 48 and 96 kHz', async () => {
  const weights = gunzipSync(readFileSync(new URL('../stems/weights/lite.bin', import.meta.url)));
  const synth = (t: number, k: number) =>
    0.4 * Math.sin(2 * Math.PI * (58 * t + 0.3 * Math.sin(2 * t))) +
    0.2 * Math.sin(2 * Math.PI * 123 * t) +
    0.15 * Math.sin(2 * Math.PI * 231 * t + 0.45 * k) +
    0.09 * Math.cos(2 * Math.PI * 642 * t + 0.5) +
    0.37 * Math.exp(-38 * (t % 0.21)) * Math.sin(2 * Math.PI * (972 * t + 1300 * t * t));
  const levels = async (rate: number) => {
    const predict = await prepareLite(wasm, weights, rate);
    const x = [0, 1].map((k) => Float32Array.from({ length: rate * 3 }, (_, j) => synth(j / rate, k)));
    const job = segments(x[0].length, rate, 'lite')[0],
      convert = converters(rate, 'lite');
    const est = convert.write(predict(convert.read(x, job)), job);
    return [0, 2, 4].map((c) =>
      Array.from({ length: 26 }, (_, k) => {
        let sum = 0;
        for (let j = 0; j < rate / 10; j++) sum += est[c][((k + 2) * rate) / 10 + j] ** 2;
        return 10 * Math.log10(sum / (rate / 10));
      }),
    );
  };
  const ref = await levels(44100);
  for (const rate of [48000, 96000]) {
    const x = await levels(rate);
    const errors = x.map((row, c) => row.reduce((a, v, j) => a + Math.abs(v - ref[c][j]), 0) / row.length);
    // The three components vary widely in level. The quietest residual
    // can move the most. The dominant bass should be stable to 0.1 dB.
    assert.ok(errors[0] < 3.6 && errors[1] < 0.1 && errors[2] < 1.1, rate + ' Hz ' + errors);
  }
});
