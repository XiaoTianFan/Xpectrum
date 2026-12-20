import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import type { AudioHistoryState } from '../../store';
import { coefficients, defaultEQ, equalize, magnitude, type Band } from '../processors/eq';
import { matchEQ, prepareEQ } from '../processors/matchEQ';
import { PcmAudio } from './pcm';
import { BLOCK, HOP_SIZE, WINDOW_SIZE, frameCount, wasmKernel } from './kernel';
import { processBlock } from './process';

const engine = wasmKernel(
  (await WebAssembly.instantiate(await readFile(new URL('./kernel.wasm', import.meta.url)))).instance,
);
function sample(planes: Float32Array[], rate: number) {
  const audioBuffer = PcmAudio.fromChannels(planes, rate),
    frames = frameCount(audioBuffer.length);
  const tiles = [];
  for (let start = 0; start < frames; start += BLOCK) {
    const end = Math.min(frames, start + BLOCK);
    const samples = planes.map((x) => x.subarray(start * HOP_SIZE, (end - 1) * HOP_SIZE + WINDOW_SIZE));
    const result = processBlock(engine, {
      samples,
      frames,
      start,
      end,
      sampleRate: rate,
      sampleCount: audioBuffer.length,
    });
    tiles.push({ ...result, peakPower: Math.max(...result.peaks) });
  }
  return {
    audioBuffer,
    sampleRate: rate,
    spectrogram: { tiles, frames, channels: planes.length, peakPower: Math.max(...tiles.map((t) => t.peakPower)) },
  } as AudioHistoryState;
}
function noise(sr: number) {
  let seed = 5763;
  return Float32Array.from(
    { length: 3 * sr + 53 },
    () => ((seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 2 ** 32 - 0.5) * 0.2,
  );
}
function curve(bands: Band[], rate: number) {
  const sections = coefficients({ ...defaultEQ(rate), bands }, rate);
  return (hz: number) => 20 * Math.log10(magnitude(sections, hz, rate));
}
const signal = new AbortController().signal;
test('Match EQ recovers bass and local peaks from actual PCM, with level and stereo differences', async () => {
  for (const sr of [44100, 96000]) {
    const x = noise(sr),
      y = x.map((v) => v * 0.24);
    const bands: Band[] = [
      [76, 8, 1.7],
      [920, 6, 2.4],
      [1650, -7, 3],
      [4200, 5, 2.4],
    ].map(([hz, gain, q]) => ({ type: 'bell', hz, gain, q, enabled: true }));
    equalize([y], sr, { ...defaultEQ(sr), bands });
    const a = sample([x, x.map((v) => -v)], sr),
      b = sample([y], sr);
    await prepareEQ([a, b], signal, engine);
    const match = matchEQ(a, b),
      actual = curve(match, sr),
      target = curve(bands, sr);
    const err = Array.from({ length: 200 }, (_, j) => {
      const hz = 45 * (16000 / 45) ** (j / 199);
      return actual(hz) - target(hz);
    });
    const mean = err.reduce((a, b) => a + b, 0) / err.length;
    const rms = Math.sqrt(err.reduce((v, e) => v + (e - mean) ** 2, 0) / err.length);
    assert.ok(Math.abs(mean) < 2 && rms < 0.45, [sr, rms, mean].join(' '));
    assert.ok(actual(76) - actual(180) > 5);
    assert.ok(match.length === 8 && match.every((b) => Math.abs(b.gain) <= 12));
    // The second fit uses immutable cached power with no repeated transform.
    await prepareEQ([a, b], signal, {
      ...engine,
      readBand() {
        throw Error('cache miss');
      },
    });
    assert.deepEqual(matchEQ(a, b), match);
  }
});

test('Match EQ compares different sample rates without inventing a large spectral tilt', async () => {
  const a = sample([noise(48000)], 48000),
    b = sample([noise(96000)], 96000);
  await prepareEQ([a, b], signal, engine);
  const response = curve(matchEQ(a, b), 48000);
  for (let hz = 40; hz < 20000; hz *= 1.1) assert.ok(Math.abs(response(hz)) < 2);
  await assert.rejects(prepareEQ([a, b], AbortSignal.abort(), engine), { name: 'AbortError' });
});

test('Match EQ refuses to fit noise or leakage in the gaps between unrelated single tones', async () => {
  const input = (f: number) =>
    sample([Float32Array.from({ length: 48000 }, (_, j) => Math.sin((2 * Math.PI * f * j) / 48000))], 48000);
  const a = input(300),
    b = input(600),
    quiet = input(0);
  await prepareEQ([a, b, quiet], signal, engine);
  assert.throws(() => matchEQ(a, b), /too little/);
  assert.throws(() => matchEQ(a, quiet), /audible/);
});
