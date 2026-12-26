// Use XPECTRUM_BASE=/path/to/checkout to interleave both releases in
// one process. No timers around simulated I/O or rendering on speakers.
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';

async function setup(root) {
  const load = (file) => import(pathToFileURL(resolve(root, 'src/lib/console', file + '.ts')));
  const { newProject, newTrack, changeTrack } = await load('model');
  const { sessionPlan, planChanges } = await load('graph');
  const { factorySample } = await load('sampleBank');
  const { visibleCurve } = await load('curveEdit');
  const { newInstrument } = await load('instrument');
  const n = 50000;
  const notes = Array.from({ length: n }, (_, i) => ({
    id: 'e' + i,
    pitch: 36 + (i % 8),
    start: i * 0.025,
    duration: 0.02,
    velocity: 100,
  }));
  let project = newProject();
  const t = newTrack('instrument', 1);
  const source = factorySample('break');
  t.instrument = { ...newInstrument(), ...source, sampler: { ...source.sampler, trigger: 'once' }, notes };
  project.tracks.unshift(t);
  const library = new Map();
  let last = sessionPlan(project, library, 48000);
  const original = last.frames;
  const points = Array.from({ length: n }, (_, i) => ({ time: i * 0.01, value: 3 * Math.sin(i / 8) }));
  const edit = (i) => {
    const mix = project.tracks[0].mix;
    const curves = {
      ...mix.curves,
      gain: [
        { time: 0, value: 0 },
        { time: 50, value: -(i % 60) },
      ],
    };
    project = changeTrack(project, t.id, { mix: { ...mix, curves } });
    const next = sessionPlan(project, library, 48000);
    const changes = planChanges(next, last);
    assert.equal(next.frames, original);
    assert.equal(next.channels[0].instrument.notes, notes);
    assert.equal(changes.channels.length, 1);
    assert.equal(changes.channels[0].instrument, undefined);
    last = next;
  };
  const pan = (i) => {
    const start = (i % 100) * 0.021;
    const result = visibleCurve(points, start, 490 + start, 2.4);
    assert.ok(result.plot.length > 1000 && result.plot.length < 5000);
    assert.ok(result.handles.length > 100 && result.handles.length < 150);
  };
  return { edit, pan };
}
const current = await setup('.');
const other = process.env.XPECTRUM_BASE && (await setup(process.env.XPECTRUM_BASE));
const median = (a) => a.slice().sort((x, y) => x - y)[a.length >>> 1];
for (const name of ['edit', 'pan']) {
  const a = [],
    b = [],
    ratios = [];
  const measure = (fn, offset) => {
    const count = 10;
    const s = performance.now();
    for (let j = 0; j < count; j++) fn(offset + j);
    return (performance.now() - s) / count;
  };
  for (let i = 0; i < 47; i++) {
    let old = 0;
    if (other && i % 2) old = measure(other[name], 10 * i);
    const revised = measure(current[name], 10 * i);
    if (other && !(i % 2)) old = measure(other[name], 10 * i);
    if (i < 12) continue;
    a.push(revised);
    if (other) {
      b.push(old);
      ratios.push(old / revised);
    }
  }
  console.log(
    JSON.stringify({ operation: name, medianMs: median(a), baseMs: median(b), pairedSpeedup: median(ratios) }),
  );
}
