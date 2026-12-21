import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { BLOCK, HOP_SIZE, frameCount, wasmKernel } from '../dsp/kernel';
import { processBlock, inputSpan } from '../dsp/process';

test('Editor full-track gain on a bus preserves Nyquist, over-range float audio and the last partial hop', async () => {
  const kernel = wasmKernel(
    (await WebAssembly.instantiate(await readFile(new URL('../dsp/kernel.wasm', import.meta.url)))).instance,
  );
  const data = Float32Array.from(
    { length: (BLOCK + 18) * HOP_SIZE + 11 },
    (_, i) => (i % 2 ? 1 : -1) * 0.7 + Math.sin(i * 0.25) * 0.35,
  );
  const frames = frameCount(data.length);
  for (const gainDb of [-6, 6]) {
    const scaled = data.map((v) => v * 10 ** (gainDb / 20));
    let clips = 0;
    for (let start = 0; start < frames; start += BLOCK) {
      const end = Math.min(start + BLOCK, frames);
      const span = inputSpan({ start, end }, frames, true);
      const samples = data.slice(span.start, end === frames ? undefined : span.start + span.length);
      const result = processBlock(kernel, {
        start,
        end,
        samples: [samples.slice(), samples],
        frames,
        sampleCount: data.length,
        sampleRate: 48000,
        gain: {
          floating: true,
          gainDb,
          channelStrategy: 'left',
          selections: [{ id: 'all', type: 'time', startX: 1, endX: 0, startY: 0, endY: 1 }],
        },
      });
      const first = start * HOP_SIZE,
        stop = end === frames ? data.length : end * HOP_SIZE;
      assert.deepEqual(result.patch.samples[0], scaled.slice(first, stop));
      assert.equal(result.patch.samples[1], null);
      clips += result.clippedSamples;
    }
    assert.equal(clips, scaled.filter((v) => Math.abs(v) > 1).length);
  }
});
