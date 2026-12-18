import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pcmBlock, exactPCM, type ExportOptions } from '../export/pcm';
import { exportRecording } from '../exportAudio';
import { excerpt } from '../export/audition';
import type { AudioHistoryState, SelectionArea } from '../../store';
import { PcmAudio } from './pcm';

const seed = 314159,
  rate = 48000;
const options: ExportOptions = { channel: 'source', scope: 'all', format: 'wav', depth: 16, rate, bitrate: 192, seed };
const sine = (length: number, amplitude: number) =>
  Float32Array.from({ length }, (_, i) => amplitude * Math.sin((2 * Math.PI * 997 * i) / rate));

test('automatic bypass needs an unprocessed sample grid, including after Undo', () => {
  const audio = {
    audioBuffer: PcmAudio.fromChannels([sine(24, 1)], rate),
    operation: { type: 'load' },
    sampleRate: rate,
    sourceDepth: 16,
  } as AudioHistoryState;
  assert.ok(exactPCM(audio, options));
  assert.ok(exactPCM(audio, { ...options, channel: 'left', scope: 'time', depth: 24 }));
  for (const patch of [{ rate: 44100 }, { channel: 'side' }, { scope: 'regions' }, { scope: 'inverse' }] as const)
    assert.ok(!exactPCM(audio, { ...options, ...patch }));
  assert.ok(!exactPCM({ ...audio, sourceDepth: 24 }, options));
  assert.ok(!exactPCM({ ...audio, operation: { ...audio.operation, type: 'gain' } }, options));
});

test('TPDF recovers a sub-step tone with uncorrelated channels, even after a seek', () => {
  const x = sine(rate * 3, 1e-5);
  for (const dither of ['triangular', 'highpass'] as const) {
    const bytes = pcmBlock([x, x], 16, false, dither, 0, seed);
    const start = 96321;
    const tail = pcmBlock([x.subarray(start), x.subarray(start)], 16, false, dither, start, seed);
    assert.ok(Buffer.from(tail).equals(Buffer.from(bytes, start * 4)));
    const codes = new Int16Array(bytes);
    let lr = 0,
      energy = 0,
      projection = 0,
      reference = 0,
      lag = 0,
      last = 0;
    for (let i = 0; i < x.length; i++) {
      const a = x[i] * 32768,
        e = codes[2 * i] - a;
      energy += e * e;
      lr += e * (codes[i * 2 + 1] - a);
      lag += e * last;
      last = e;
      projection += a * codes[2 * i];
      reference += a * a;
    }
    assert.ok(Math.abs(projection / reference - 1) < 0.025);
    assert.ok(Math.abs(energy / x.length - 0.25) < 0.008);
    assert.ok(Math.abs(lr / energy) < 0.015);
    assert.ok(dither === 'highpass' ? lag / energy < -0.2 : Math.abs(lag / energy) < 0.015);
  }
});

test('float retains overload, integers saturate, forced dither never touches float', () => {
  const x = Float32Array.of(-1.4, 0, 1.4);
  assert.deepEqual(new Float32Array(pcmBlock([x], 32, false, 'triangular')), x);
  const stats = { saturated: 0 };
  assert.deepEqual(new Int16Array(pcmBlock([x], 16, false, 'off', 0, seed, stats)), Int16Array.of(-32768, 0, 32767));
  assert.equal(stats.saturated, 2);
});

test('export reports saturations across chunks and after forced dither', async () => {
  const audio = PcmAudio.fromChannels([new Float32Array(rate).fill(1.3)], rate);
  const stats = { saturated: 0 };
  await exportRecording(audio, [], { ...options, dither: 'triangular' }, new AbortController().signal, () => {}, stats);
  assert.equal(stats.saturated, rate);
});

test('last-six-second audition matches the joined, resampled export byte for byte', async () => {
  const audio = PcmAudio.fromChannels([sine(10 * rate, 0.3), sine(10 * rate, 0.45)], rate);
  const ranges: SelectionArea[] = [
    { id: 'a', type: 'time', startX: 0.1, endX: 0.45, startY: 0, endY: 1 },
    { id: 'b', type: 'time', startX: 0.53, endX: 0.98, startY: 0, endY: 1 },
  ];
  const signal = new AbortController().signal;
  for (const format of ['wav', 'aiff'] as const)
    for (const depth of [16, 24] as const) {
      const job: ExportOptions = {
        ...options,
        scope: 'time',
        format,
        depth,
        rate: 22050,
        dither: depth === 16 ? 'triangular' : 'highpass',
      };
      const { wet, dry, error, first } = await excerpt(audio, ranges, job, 'tail', signal);
      const data = await (await exportRecording(audio, ranges, job, signal, () => {})).arrayBuffer();
      const offset = (format === 'aiff' ? 54 : 44) + (first * 2 * depth) / 8;
      const expected = Buffer.from(pcmBlock(wet, depth, format === 'aiff'));
      assert.equal(wet[0].length, 6 * job.rate);
      assert.ok(first > 0 && expected.equals(Buffer.from(data, offset, expected.length)));
      for (let i = 0; i < wet[0].length; i += 347) assert.equal(error[0][i], Math.fround(wet[0][i] - dry[0][i]));
    }
});
