// Paired with bench:console -- --studio. This isolates the contribution
// of the stereo delay, including the input copy and the wet/dry mix.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';

const load = (name) =>
  import(pathToFileURL(resolve(process.env.XPECTRUM_BASE || '.', 'src/lib/console', name + '.ts')));
const { Rack } = await load('inserts');
const { newStrip } = await load('model');

for (const kind of ['integer', 'fixed', 'sweep']) {
  const rate = kind === 'fixed' ? 44100 : 48000;
  const count = 32,
    block = 128;
  const inputs = Float64Array.from({ length: block }, (_, i) => 0.1 * Math.sin(i * 0.8));
  const left = new Float64Array(block),
    right = new Float64Array(block);
  const racks = Array.from({ length: count }, (_, i) => {
    const rack = new Rack(rate);
    const fx = { ...newStrip().fx, feedback: 58, delayMs: 21 + (i % 8), echo: 48 };
    rack.configure(
      fx,
      true,
      kind === 'sweep'
        ? {
            'fx.delayMs': [
              { time: 0, value: 12.5 },
              { time: 30, value: 112.055 },
            ],
          }
        : undefined,
    );
    return rack;
  });
  const times = [];
  let energy = 0;
  for (let i = 0; i < 1900; i++) {
    const start = performance.now();
    for (const rack of racks) {
      left.set(inputs);
      right.set(inputs);
      rack.process(left, right, block, false, i * block);
    }
    if (i >= 400) times.push(performance.now() - start);
    energy += left[29] ** 2 + right[75] ** 2;
  }
  assert.ok(Number.isFinite(energy) && energy > 0);
  times.sort((a, b) => a - b);
  const q = (fraction) => times[Math.floor(times.length * fraction)].toFixed(4);
  const deadline = (block * 1000) / rate;
  console.log(
    count +
      ' ' +
      kind +
      ' stereo delays at ' +
      rate +
      ' Hz · median ' +
      q(0.5) +
      ' ms · p95 ' +
      q(0.95) +
      ' ms · p99 ' +
      q(0.99) +
      ' ms · ' +
      times.filter((t) => t > deadline).length +
      '/' +
      times.length +
      ' above ' +
      deadline.toFixed(3) +
      ' ms',
  );
}
