// Synthetic test signals only. Use XPECTRUM_BASE to interleave a checkout
// supporting the same lane types. Compare the actual outputs on each pass.
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const rate = 48000;
const span = 128;
async function fixtures(root) {
  const load = (name) => import(pathToFileURL(resolve(root, 'src/lib/console', name + '.ts')));
  const { newTrack } = await load('model');
  const { Sampler } = await load('samplerEngine');
  const { sliceAt, samplerPreset } = await load('sampler');
  const { makeSample } = await load('sampleData');
  const { automationParameters } = await load('automation');
  const { performedNotes, chordDefault, melodyDefault } = await load('midiDevices');
  const { progressionDefault } = await load('progression');
  const track = newTrack('instrument', 1);
  const count = 64;
  const data = Float32Array.from(
    { length: count * 4096 },
    (_, i) => 0.25 * Math.sin(i * 0.1) + 0.1 * Math.cos(i * 0.037),
  );
  const sample = makeSample('Sweep', rate, [data]);
  const sampler = {
    ...samplerPreset('clean', sample),
    mode: 'slices',
    trigger: 'gate',
    loop: 'forward',
    mapping: 'keys',
    base: 36,
    voices: 16,
    slices: Array.from({ length: count }, (_, i) => sliceAt(4096 * i)),
  };
  const notes = Array.from({ length: 300 }, (_, i) => ({
    id: String(i),
    start: 0.0427 * i,
    pitch: 36 + ((i * 13) % count),
    duration: 0.055,
    velocity: 90,
  }));
  track.instrument = { ...track.instrument, sampler, sample, notes };
  for (let i = 1; i <= count; i++) {
    for (const name of ['gain', 'pan']) {
      track.mix.curves['sampler.pad.' + i + '.' + name] = Array.from({ length: 2048 }, (_, j) => ({
        time: j * 0.006,
        value: (name === 'gain' ? 6 : 90) * Math.sin(i + j / 9),
      }));
    }
  }
  const engine = new Sampler(rate);
  engine.configure(track.instrument, track.mix.curves);
  const left = new Float64Array(span),
    right = new Float64Array(span);
  const kit = (i) => {
    const begin = (i * span) % (rate * 12);
    left.fill(0);
    right.fill(0);
    engine.render(left, right, begin, span);
    return left[i % span] - right[(i + 3) % span];
  };
  const controls = () => automationParameters(track, track.mix).length;
  const harmony = newTrack('instrument', 2);
  harmony.midiDevices = {
    recorded: true,
    chords: {
      ...chordDefault,
      enabled: true,
      mode: 'progression',
      progression: { ...progressionDefault, colour: 'seventh', repeats: 16, degrees: [0, 2, 5, 4, 3, 2, 5, 6] },
    },
  };
  const chords = (i) => {
    const curves = {
      ...harmony.mix.curves,
      'midi.progression.centre': [
        { time: 0, value: 48 },
        { time: 41, value: 64 + (i % 11) },
        { time: 232, value: 70 },
      ],
    };
    const v = performedNotes({ ...harmony, mix: { ...harmony.mix, curves } }, { bpm: 114, beats: 4 });
    let signature = 0;
    for (const n of v) signature = (signature * 31 + n.pitch) | 0;
    return signature;
  };
  const roles = {};
  for (const part of ['melody', 'bass', 'percussion']) {
    const t = newTrack('instrument', 1);
    t.instrument.notes = Array.from({ length: 30_000 }, (_, i) => ({
      start: i * 0.1,
      duration: 0.1,
      pitch: 50 + (i % 14),
      velocity: 88,
      id: 'n' + i,
    }));
    t.midiDevices = {
      recorded: false,
      melody: {
        ...melodyDefault,
        enabled: true,
        part,
        tokens: Array(64).fill(0),
        repeats: 32,
        prompt: 'recorded',
      },
    };
    roles[part] = (i) => {
      const curves = {
        ...t.mix.curves,
        'midi.melody.temperature': [
          { time: 0, value: 30 },
          { time: 511, value: 130 + i },
        ],
      };
      return performedNotes({ ...t, mix: { ...t.mix, curves } }, { bpm: 120, beats: 4 });
    };
  }
  return { kit, controls, chords, left, right, roles };
}
const a = await fixtures('.');
const b = process.env.XPECTRUM_BASE && (await fixtures(process.env.XPECTRUM_BASE));
function stats(t) {
  const sort = t.toSorted((x, y) => x - y);
  return { median: sort[sort.length >> 1], p95: sort[Math.floor(sort.length * 0.95)] };
}
if (b) {
  for (const i of [...Array(259).keys(), 400, 50, 3600, 4120, 4095, 1]) {
    a.kit(i);
    b.kit(i);
    assert.deepEqual(a.left, b.left);
    assert.deepEqual(a.right, b.right);
  }
}
for (const [name, count] of [
  ['kit', 80],
  ['controls', 60],
  ['chords', 1],
]) {
  function run(x, i) {
    let v = 0;
    const fn = x[name],
      start = performance.now();
    for (let j = 0; j < count; j++) v += fn(i * count + j);
    return { t: (performance.now() - start) / count, v };
  }
  const times = [],
    old = [],
    factors = [];
  for (let i = 0; i < 42; i++) {
    let prev;
    if (b && i % 2) prev = run(b, i);
    const sample = run(a, i);
    if (b && !(i % 2)) prev = run(b, i);
    assert.ok(Number.isFinite(sample.v));
    if (prev) assert.equal(sample.v, prev.v);
    if (i < 11) continue;
    times.push(sample.t);
    if (prev) {
      old.push(prev.t);
      factors.push(prev.t / sample.t);
    }
  }
  console.log(
    JSON.stringify({
      operation: name,
      ms: stats(times),
      oldMs: b ? stats(old) : undefined,
      pairedSpeedup: b ? stats(factors).median : undefined,
    }),
  );
}

// Thirty-two consecutive 64-step phrases. Move one end of a sloping
// temperature curve in 1% increments. Compare MIDI data outside timing.
for (const part of Object.keys(a.roles)) {
  const times = [],
    old = [],
    factors = [];
  const run = (source, i) => {
    const t = performance.now(),
      notes = source.roles[part](i);
    return { time: performance.now() - t, notes };
  };
  for (let i = 0; i < 32; i++) {
    let prev;
    if (b && i & 1) prev = run(b, i);
    const sample = run(a, i);
    if (b && !(i & 1)) prev = run(b, i);
    assert.ok(sample.notes.length);
    if (prev) assert.deepEqual(sample.notes, prev.notes);
    if (i < 6) continue;
    times.push(sample.time);
    if (prev) {
      old.push(prev.time);
      factors.push(prev.time / sample.time);
    }
  }
  console.log(
    JSON.stringify({
      operation: part,
      ms: stats(times),
      oldMs: b ? stats(old) : undefined,
      pairedSpeedup: b ? stats(factors).median : undefined,
    }),
  );
}
