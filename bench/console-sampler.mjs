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

// Navigate around 92 seconds into an already configured set of voices.
// Measure reconstruction and reading one frame. The first 50 seeks
// warm the runtime and the lane integral, then collect 120 results.
const seeks = [];
const r = 48000;

const source = factorySample('tines');
for (const k of ['none', 'expression', 'vibrato', 'tune', 'both', 'dense']) {
  const notes = Array.from({ length: 24 }, (_, i) => ({
    id: '' + i,
    pitch: 40 + i,
    velocity: 91,
    start: i * 0.125,
    duration: 160,
    expression:
      k === 'expression'
        ? Array.from({ length: 16 }, (_, j) => ({ at: j / 16, bend: (j % 5) - 2, modulation: j * 6 }))
        : undefined,
  }));
  const state = {
    ...source,
    sampler: { ...source.sampler, loop: 'forward', voices: 24, vibrato: ['vibrato', 'both'].includes(k) ? 110 : 0 },
    notes,
  };
  const eng = new Sampler(r);
  const curves = ['tune', 'both', 'dense'].includes(k)
    ? {
        'sampler.tune': Array.from({ length: k === 'dense' ? 4096 : 5 }, (_, i) => ({
          time: (i * 160) / (k === 'dense' ? 4096 : 5),
          value: 12 * Math.sin(i),
        })),
      }
    : {};
  eng.configure(state, curves);
  const l = new Float64Array(128),
    rr = new Float64Array(128);
  const ms = [];
  for (let i = 0; i < 170; i++) {
    const at = Math.round(92 * r + i * 2013);
    l.fill(0);
    rr.fill(0);
    const t = performance.now();
    eng.seek();
    eng.render(l, rr, at, 1);
    if (i >= 50) ms.push(performance.now() - t);
    assert.ok(Number.isFinite(l[0]) && Number.isFinite(rr[0]));
  }
  ms.sort((a, b) => a - b);
  const quantile = (q) => +ms[Math.floor(ms.length * q)].toFixed(4);
  seeks.push({ motion: k, voices: 24, medianMs: quantile(0.5), p95Ms: quantile(0.95), p99Ms: quantile(0.99) });
}
console.table(seeks);
