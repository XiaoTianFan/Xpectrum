import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import { PcmAudio, PAGE_SIZE } from '../dsp/pcm';
import { peakColumns, preparePeaks } from './waveform';

test('both waveform paths retain exact peaks in whole pages and fragments across zoom, stereo and non-linear time', async () => {
  const length = PAGE_SIZE * 5 + 239;
  const planes = [0, 1].map((ch) => {
    const data = Float32Array.from({ length }, (_, i) => Math.sin((i + ch) * 0.117) * 0.31);
    for (let x = PAGE_SIZE; x < length; x += PAGE_SIZE) {
      data[x - 1] = ch ? -2 : 3;
      data[x] = ch ? 1.5 : -1.1;
    }
    data[length - 1] = ch ? 2 : -4;
    return data;
  });

  function check() {
    // Fresh pages prevent the second run from hitting the fallback's cache.
    const audio = PcmAudio.fromChannels(
      planes.map((c) => c.slice()),
      48000,
    );
    for (const width of [1, 2, 7, 131, 1536]) {
      for (const [startX, endX] of [
        [0, 1],
        [0.07, 0.907],
        [0.64, 0.6405],
      ]) {
        for (const warp of [undefined, (x: number) => x * x]) {
          const step = ((endX - startX) * length) / width;
          const boundary = (x: number) => {
            const pos = startX * length + step * x;
            return Math.floor(warp ? warp(pos / length) * length : pos);
          };
          let count = 0;
          for (const { channel, x, lows, highs } of peakColumns(audio, { startX, endX }, width, warp)) {
            for (let i = 0; i < lows.length; i++) {
              const a = Math.min(length - 1, boundary(x + i));
              const b = Math.min(length, Math.max(a + 1, boundary(x + i + 1)));
              let min = Infinity,
                max = -Infinity;
              for (let j = a; j < b; j++) {
                min = Math.min(min, planes[channel][j]);
                max = Math.max(max, planes[channel][j]);
              }
              assert.equal(lows[i], min);
              assert.equal(highs[i], max);
              count++;
            }
          }
          assert.equal(count, 2 * width);
        }
      }
    }
  }
  check();
  const bytes = await readFile(new URL('../dsp/waveform.wasm', import.meta.url));
  await preparePeaks(Uint8Array.from(bytes).buffer);
  check();
});
