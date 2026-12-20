import { readFile } from 'node:fs/promises';
import { simdRate } from '../src/lib/processors/varispeed.ts';
import { createStretch as factory } from '../dsp/stretch.mjs';
import { PcmAudio } from '../src/lib/dsp/pcm.ts';
import { timeReader, retime } from '../src/lib/processors/retime.ts';
import { toolsFor } from '../src/lib/processors/model.ts';
const bytes = await readFile(new URL('../src/lib/dsp/varispeed.wasm', import.meta.url));
const converter = simdRate((await WebAssembly.instantiate(bytes)).instance);
const rate = 48000,
  length = rate * Number(process.argv[2] || 180),
  defaults = toolsFor(rate);
const x = new Float32Array(length);
for (let i = 0; i < length; i++) x[i] = 0.88 * Math.sin(i * 0.05) + 0.15 * Math.cos(i * 0.13);
const planes = [x, x.slice()],
  span = { start: 0, end: length };
for (const effect of [
  { ...defaults.pitch, semitones: 3 },
  {
    ...defaults.stretch,
    percent: 120,
    pins: [
      { x: 0, y: 0 },
      { x: 0.47, y: 0.54 },
      { x: 1, y: 1 },
    ],
  },
]) {
  const src = PcmAudio.fromChannels(planes, rate),
    trials = [];
  for (let i = 0; i < 9; i++) {
    const start = performance.now();
    const reader = await timeReader(src, effect, span, factory, converter);
    const audio = PcmAudio.stream(rate, 2, reader.size, reader.chunk, reader.read, 'continuous');
    for (let c = 0; c < 2; c++) audio.read(c, Math.floor(length * 0.52), 4096);
    trials.push(performance.now() - start);
  }
  const first = trials.sort((a, b) => a - b)[4];
  const t = performance.now();
  const result = await retime(planes, rate, effect, span, () => {}, factory, converter);
  const full = performance.now() - t;
  console.log(effect.kind, { length, rendered: result.planes[0].length, first, full, ratio: full / first });
}
