// Isolate the worklet's private scheduling cost from UI note editing
// and transport. Compare the exact same velocity change to a cold
// schedule. Timings exclude the input edit itself and audio I/O.
import assert from 'node:assert/strict';
import { newInstrument } from '../src/lib/console/instrument.ts';
import { Sampler } from '../src/lib/console/samplerEngine.ts';
import { factorySample } from '../src/lib/console/sampleBank.ts';
import { spliceItems } from '../src/lib/console/arrayEdit.ts';

const n = Number(process.env.PATTERN_NOTES || 50000);
assert.ok(Number.isInteger(n) && n >= 128 && n <= 50000);
const results = [];
for (const [sound, layers] of [
  ['glass', 'velocity'],
  ['break', 'velocity'],
  ['tines', 'velocity'],
  ['tines', 'cycle'],
]) {
  const a = factorySample(sound);
  const notes = Array.from({ length: n }, (_, i) => ({
    id: 'ev' + i,
    start: i * 0.07,
    duration: 0.06,
    velocity: 100,
    pitch: 36 + (i % 12),
  }));
  const state = { ...newInstrument(), ...a, sampler: { ...a.sampler, layers }, notes };
  const continuous = new Sampler(48000);
  continuous.configure(state);
  const updates = [],
    rebuilds = [];
  for (let i = 0; i < 110; i++) {
    const k = Math.floor(n / 2) + (i % 60);
    state.notes = spliceItems(state.notes, k, k + 1, [{ ...state.notes[k], velocity: 1 + (i % 127) }]);
    const fresh = new Sampler(48000);
    const t = performance.now();
    continuous.configure(state);
    const u = performance.now();
    fresh.configure(state);
    const end = performance.now();
    if (i >= 10) {
      updates.push(u - t);
      rebuilds.push(end - u);
    }
    if (i % 10 === 0) {
      const probe = (engine) => {
        const x = new Float64Array(128),
          y = new Float64Array(128);
        engine.seek();
        engine.render(x, y, Math.round(state.notes[k].start * 48000) + 400, 128);
        return [x, y];
      };
      assert.deepEqual(probe(continuous), probe(fresh));
    }
  }
  const measure = (a, i = 50) => +a.sort((a, b) => a - b)[i].toFixed(4);
  results.push({
    sound,
    layers,
    notes: n,
    fullMs: measure(rebuilds),
    editMs: measure(updates),
    editP95Ms: measure(updates, 95),
  });
}
console.table(results);
