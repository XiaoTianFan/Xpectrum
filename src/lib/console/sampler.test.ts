import { test } from 'node:test';
import assert from 'node:assert/strict';
import { instrumentEnd, newInstrument, type InstrumentState, type MidiNote } from './instrument';
import { archive, readArchive, mixerTemplate, validateSessionHeader } from './project';
import { PcmAudio } from '../dsp/pcm';
import { assemble, namedKey } from './sampleAssembly';
import { captureSample } from './sampleImport';
import { newProject, newTrack, changeTrack, newClip } from './model';
import {
  keyTable,
  keyLayer,
  keyGroups,
  samplerPreset,
  sliceAt,
  sampleRange,
  padIndex,
  padPitch,
  type SamplerPatch,
} from './sampler';
import { windowAt, type SampleWindow } from './samplerWindow';
import { Sampler } from './samplerEngine';
import { makeSample } from './sampleData';
import { spliceItems } from './arrayEdit';
import { factorySample } from './sampleBank';
import { slicePattern, phraseDefault, originalPhrase } from './slicePhrase';
import { inspectTuning, inspectSample, sampleCuts, cutDefaults } from './sampleAnalysis';
import { buildPlan, mergeChanges, planChanges, revisionOf } from './graph';
import { Mixer } from './render';
import { automationParameters, validLane } from './automation';
const rate = 48000;
const n = 4800;
const sine = (freq: number, seconds = 0.1, sr = rate) =>
  Float32Array.from({ length: Math.round(sr * seconds) }, (_, i) => Math.sin((2 * Math.PI * i * freq) / sr));
const source = makeSample('Keys', rate, [sine(440), sine(550)]);
const defaults = { ...samplerPreset('clean', source), gain: 0, attack: 0, fade: 0, sensitivity: 0, release: 1 };
const note = (pitch = 60, duration = 0.1): MidiNote => ({
  id: crypto.randomUUID(),
  pitch,
  velocity: 105,
  start: 0,
  duration,
});
function instrument(p: Partial<SamplerPatch> = {}, notes = [note()], sample = source): InstrumentState {
  return { ...newInstrument(), sampler: { ...defaults, ...p }, sample, notes };
}
function render(s: InstrumentState, length: number, start = 0, block = 128, curves = {}) {
  const engine = new Sampler(rate);
  engine.configure(s, curves);
  const a = new Float64Array(length),
    b = new Float64Array(length);
  for (let i = 0; i < length; i += block) {
    engine.render(a.subarray(i), b.subarray(i), start + i, Math.min(block, length - i));
  }
  return [a, b];
}
const rms = (a: Float64Array) => Math.sqrt(a.reduce((n, v) => n + v * v, 0) / a.length);
const signal = new AbortController().signal;
test('sampler preserves stereo, exact identity, reverse, slice isolation, muted keys and keyboard map', () => {
  const [a, b] = render(instrument(), n);
  assert.deepEqual(Float32Array.from(a), source.planes[0]);
  assert.deepEqual(Float32Array.from(b), source.planes[1]);
  const p = {
    ...defaults,
    mode: 'slices' as const,
    trigger: 'once' as const,
    slices: [sliceAt(0), { ...sliceAt(n / 2), reverse: true }],
  };
  for (const mapping of ['keys', 'kit'] as const) {
    const mapped = { ...p, mapping };
    for (let i = 0; i < 64; i++) assert.equal(padIndex(mapped, padPitch(mapped, i)), i);
  }
  const [reverse] = render(instrument(p, [note(37, 0.005)]), n);
  assert.deepEqual(Float32Array.from(reverse.slice(0, n / 2)), source.planes[0].slice(n / 2).reverse());
  assert.equal(rms(reverse.slice(n / 2)), 0);
  assert.equal(rms(render(instrument(p, [note(38)]), n)[0]), 0);
  const impulse = makeSample('Isolation', rate, [Float32Array.from({ length: n }, (_, i) => (i >= n / 2 ? 1 : 0))]);
  for (const tune of [-12, 6, 18, 24, 36]) {
    const [x] = render(instrument({ ...p, tune }, [note(36)], impulse), n);
    assert.equal(rms(x), 0);
  }
});
test('forward and reflected loops are continuous across seeks, note-offs and quanta', () => {
  for (const loop of ['forward', 'bounce'] as const)
    for (const reverse of [false, true]) {
      const state = instrument({ loop, reverse, loopIn: 470, loopOut: 1200, crossfade: 3 }, [note(60, 0.2)]);
      const full = render(state, 12000)[0];
      const split = render(state, 12000, 0, 217)[0];
      assert.deepEqual(full, split);
      const seek = render(state, 1000, 7000)[0];
      assert.deepEqual(full.slice(7000, 8000), seek);
      assert.ok(rms(full.slice(8000, 9200)) > 0.4);
      assert.equal(rms(full.slice(9700)), 0);
      let edge = 0;
      for (let j = 1; j < 9400; j++) edge = Math.max(edge, Math.abs(full[j] - full[j - 1]));
      assert.ok(edge < 0.09, 'loop seam ' + edge);
    }
});
test('playable while stopped, choke groups and live panic leave no ringing voices', () => {
  const engine = new Sampler(rate);
  const patch = instrument(
    {
      mode: 'slices',
      slices: [
        { ...sliceAt(0), group: 1 },
        { ...sliceAt(n / 2), group: 1 },
      ],
      trigger: 'once',
    },
    [],
  );
  engine.configure(patch);
  const a = new Float64Array(256),
    b = new Float64Array(256);
  const event = { id: 'pad', pitch: 36, velocity: 90 };
  engine.play({ ...event, type: 'on' });
  engine.render(a, b, 0, 256);
  assert.ok(rms(a) > 0.6);
  a.fill(0);
  engine.play({ ...event, pitch: 37, type: 'on' });
  engine.play({ ...event, pitch: 37, type: 'off' });
  engine.render(a, b, 256, 256);
  assert.equal(engine.hasLiveNotes(), true);
  assert.deepEqual(Float32Array.from(a.slice(80)), source.planes[0].slice(n / 2 + 80, n / 2 + 256));
  engine.play({ ...event, type: 'panic' });
  a.fill(0);
  engine.render(a, b, 512, 256);
  assert.equal(rms(a.slice(70)), 0);
  assert.equal(engine.hasLiveNotes(), false);
});
test('pitch conversion keeps the passband and rejects folded tones across octaves', () => {
  for (const tune of [7, 12, 19, 24, 31, 36]) {
    const factor = 2 ** (tune / 12);
    function energy(frac: number) {
      const s = makeSample('Tone', rate, [sine((rate * 0.5 * frac) / factor)]);
      const frames = Math.floor(n / factor);
      return rms(render(instrument({ tune }, [note()], s), frames)[0].slice(100, -100));
    }
    assert.ok(energy(0.48) > 0.69);
    assert.ok(energy(0.85) > 0.66, 'upper passband ' + tune);
    assert.ok(energy(1.1) < 0.01, 'fold-back ' + tune);
    assert.ok(energy(1.34) < 0.002, 'stopband ' + tune);
  }
  const state = instrument({ trigger: 'once', tune: -12 }, [note(60, 0.001)]);
  assert.equal(instrumentEnd(state), 0.2);
  assert.ok(instrumentEnd(state, { 'sampler.vibrato': [{ time: 0, value: 200 }] }) >= 0.224);
  const legato = instrument({ voices: 1, glide: 99, trigger: 'once' }, [
    note(48, 0.001),
    { ...note(60, 0.002), start: 0.15 },
  ]);
  const signal = render(legato, 15000)[0];
  let tail = signal.length - 1;
  while (tail >= 0 && !signal[tail]) tail--;
  assert.ok(tail > 0.25 * rate && instrumentEnd(legato) * rate >= tail);
  const [a] = render(state, n * 2 + 64);
  assert.ok(rms(a.slice(n, n * 2)) > 0.65);
  assert.equal(rms(a.slice(n * 2)), 0);
});
test('sampler metadata validation and binary archive share samples across tracks and strip template media', async () => {
  const p = newProject();
  for (let i = 1; i <= 2; i++) {
    const t = newTrack('instrument', i);
    t.instrument = instrument({ tune: i });
    t.mix.curves['sampler.gain'] = [
      { time: 0, value: -9 },
      { time: 1, value: 0 },
    ];
    assert.ok(automationParameters(t, t.mix).some((v) => v.key === 'sampler.gain'));
    p.tracks.unshift(t);
  }
  const file = await archive(p, new Map(), 'Two voices', signal, () => {});
  const headerSize = 12 + new DataView(await file.slice(0, 12).arrayBuffer()).getUint32(8, true);
  assert.equal(file.size - headerSize, n * 2 * 4);
  const { project: q } = await readArchive(file, signal, () => {});
  assert.deepEqual(q.tracks[0].instrument, p.tracks[0].instrument);
  assert.equal(q.tracks[0].instrument.sample, q.tracks[1].instrument.sample);
  const template = mixerTemplate(p);
  assert.equal(template.tracks[0].instrument.sample, undefined);
  const empty = await archive(p, new Map(), 'Template', signal, () => {}, true);
  assert.equal(empty.size, 12 + new DataView(await empty.slice(0, 12).arrayBuffer()).getUint32(8, true));
  await assert.rejects(readArchive(file.slice(0, -1), signal, () => {}));
  await assert.rejects(readArchive(new Blob([file.slice(0, -4), new Float32Array([NaN])]), signal, () => {}));
  for (const patch of [
    { start: -1 },
    { end: n + 1 },
    { loopIn: 200, loopOut: 140 },
    { voices: 90 },
    { slices: [sliceAt(0), sliceAt(0)] },
  ]) {
    const i = p.tracks[0].instrument;
    const project = changeTrack(p, p.tracks[0].id, { instrument: { ...i, sampler: { ...i.sampler, ...patch } } });
    assert.throws(() => validateSessionHeader({ project, title: 'Bad', documents: [] }));
  }
});
test('sampler parameters and pitch automation update the renderer without resending PCM', () => {
  const p = newProject(),
    t = newTrack('instrument', 1);
  t.instrument = instrument({});
  p.tracks.unshift(t);
  const a = buildPlan(p, new Map(), rate);
  const state = t.instrument;
  const q = changeTrack(p, t.id, { instrument: { ...state, sampler: { ...state.sampler, gain: -6 } } });
  const b = buildPlan(q, new Map(), rate);
  const delta = planChanges(b, a);
  assert.ok(JSON.stringify(delta).length < 2200);
  const merged = mergeChanges(a, delta);
  assert.equal(merged.channels[0].instrument.sample, state.sample);
  assert.notEqual(revisionOf(a, new Map(), t.id), revisionOf(b, new Map(), t.id));
  const m = new Mixer(a, new Map());
  m.process(0, 128);
  const x = rms(m.master.left.slice(0, 128));
  const u = new Mixer(merged, new Map());
  u.process(0, 128);
  assert.ok(Math.abs(rms(u.master.left.slice(0, 128)) / x - 0.501) < 0.002);
  const s = new Sampler(rate);
  s.configure(state, { 'sampler.tune': [{ time: 0, value: 12 }] });
  const samples = new Float64Array(256);
  s.render(samples, new Float64Array(256), 0, 256);
  assert.ok(Math.abs(samples[144] - source.planes[0][288]) < 0.001);
});
test('attack, silence and pitch detectors find synthetic events without a false tuning for noise', () => {
  for (const rate of [8000, 44100, 48000, 96000]) {
    for (const hz of [55, 261.62557, 440, 1046.5]) {
      const a = sine(hz, 0.4, rate);
      const estimate = inspectSample([a], rate, 0, a.length).hz;
      assert.ok(Math.abs(1200 * Math.log2(estimate / hz)) < 2, 'cents ' + 1200 * Math.log2(estimate / hz));
    }
    const a = new Float32Array(rate * 4);
    let seed = 0x52406;
    for (let i = 0; i < a.length; i++) {
      const t = (i / rate) % 0.25;
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      a[i] = (seed / 2 ** 31 - 1) * Math.exp(-t * 34) * (0.3 + 0.5 * (Math.floor((4 * i) / rate) % 3 === 0 ? 1 : 0));
    }
    const s = makeSample('Hits', rate, [new Float32Array(a.length), a]);
    const p = samplerPreset('pads', s);
    const info = inspectSample(s.planes, rate, 0, a.length);
    assert.equal(info.hz, undefined);
    for (const method of ['transients', 'silence', 'beats', 'equal'] as const) {
      const cuts = sampleCuts(s, p, { ...cutDefaults, method, beats: 0.5, gap: 45 }, 120, info);
      assert.equal(cuts.length, 16, method + ' ' + rate);
      assert.ok(
        cuts.every((c, i) => Math.abs(c.frame / rate - i * 0.25) < 0.004),
        method + ' ' + rate,
      );
    }
    const trim = sampleRange({ ...p, slices: [sliceAt(0), sliceAt(rate)] }, rate / 2, rate * 2);
    assert.deepEqual(
      trim.slices.map((s) => s.frame),
      [rate / 2, rate],
    );
  }
});

test('fractional tuning preserves treble and an isolated slice stays isolated across the resampling pyramid', () => {
  const upper = sine(20400);
  const [audio] = render(instrument({ fine: 1.73 }, [note()], makeSample('air', rate, [upper])), n - 10);
  assert.ok(rms(audio.slice(200, -200)) > 0.67);
  const planes = sine(950);
  planes.fill(0, 897, 3832);
  const s = makeSample('silence', rate, [planes]);
  for (const pitch of [84, 89, 101, 119])
    for (const reverse of [false, true]) {
      const [samples] = render(instrument({ ...sampleRange(defaults, 897, 3832), reverse }, [note(pitch)], s), 1500);
      assert.equal(rms(samples), 0);
    }
});
test('sampler imports a copy of the trimmed session clip before inserts with correct split-fade phase and gain', async () => {
  const mono = sine(311);
  const pcm = PcmAudio.fromChannels([mono], rate);
  const library = new Map([[1, { id: 1, name: 'Mono', version: '1', color: 'red', buffer: pcm }]]);
  const clip = {
    ...newClip('track', 1, 0.00001),
    offset: 0.01,
    length: 0.075,
    gain: -6,
    fadeIn: 0.014,
    fadeInPhase: { elapsed: 0.001, duration: 0.015 },
    fadeOut: 0.011,
  };
  const start = 0.002;
  const sample = await captureSample({ name: 'note', pcm, clip, library }, start, 0.073, signal, () => {});
  assert.equal(sample.channels, 1);
  assert.equal(sample.frames, 3504);
  const lev = 10 ** (-6 / 20);
  for (let i = 0; i < sample.frames; i++) {
    const inGain = Math.sin((Math.PI / 2) * Math.min(1, (i + 144) / 720));
    const outGain = Math.sin((Math.PI / 2) * Math.min(1, (sample.frames - 1 - i) / 528));
    const expected = mono[576 + i] * lev * inGain * outGain;
    assert.ok(Math.abs(expected - sample.planes[0][i]) < 0.000001, 'gain at ' + i);
  }
  assert.deepEqual(mono, sine(311));
  await assert.rejects(() => captureSample({ name: 'test', pcm }, 0.3, 0.01, signal, () => {}), /inside the audio/);
});

test('root learning covers the piano range and rejects colored noise and pitch sweeps', () => {
  for (const sr of [8000, 22050, 44100, 48000, 96000]) {
    for (const root of [21, 22, 23, 57, 74, 93, 96, 101, 105, 108]) {
      const hz = 440 * 2 ** ((root - 69 + 0.119) / 12);
      if (hz >= sr * 0.45) continue;
      const x = sine(hz, 0.38, sr);
      const hit = inspectTuning([x], sr, [0, x.length])[0];
      assert.equal(hit?.root, root, sr + ' Hz, key ' + root);
      assert.ok(Math.abs(hit.correction + 11.9) < 2);
    }
    const noise = new Float32Array(Math.ceil(sr * 0.3));
    let seed = 505737;
    for (let i = 1; i < noise.length; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      noise[i] = 0.95 * noise[i - 1] + 0.05 * (seed / 2 ** 31 - 1);
    }
    const sweep = Float32Array.from(noise, (_, i) => Math.sin(2 * Math.PI * (i / sr) * (184 + (3500 * i) / sr)));
    for (const x of [noise, sweep]) assert.equal(inspectTuning([x], sr, [0, x.length])[0], null);
  }
});
test('root learning checks the harmonic series, including a missing first partial and a noisy attack', () => {
  const sr = 44100;
  const make = (root: number, overtones: number[], noisy = false) => {
    const f = 440 * 2 ** ((root - 69) / 12);
    let seed = 721865;
    const input = Float32Array.from({ length: sr * 0.5 }, (_, i) => {
      const phase = (2 * Math.PI * i * f) / sr;
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const attack = noisy && i < 0.135 * sr ? (seed / 2 ** 31 - 1) * 1.7 : 0;
      return attack + overtones.reduce((v, a, j) => v + a * Math.sin(phase * (j + 1)), 0);
    });
    const hit = inspectTuning([input], sr, [0, input.length])[0];
    assert.equal(hit?.root, root);
    assert.ok(Math.abs(hit.correction) < 4);
  };
  make(38, [0, 0, 0.98, 0.26, 0, 0.18, 0, 0, 0.13, 0, 0.14]);
  make(48, [0.24, 0.09, 1, 0, 0.11]);
  make(43, [0.8, 0.24, 0.26, 0.1], true);
  make(93, [0.65, 0.94, 0, 0.15]);
});
test('zones assign the nearest root, detect detuned strikes and ignore unpitched cuts', () => {
  const { sample: s, sampler: p } = factorySample('tines');
  const roots = inspectTuning(s.planes, s.rate, [...p.slices.map((v) => v.frame), p.end]);
  assert.deepEqual(
    roots.map((v) => v.root),
    p.slices.map((v) => v.root),
  );
  for (const v of roots) assert.ok(Math.abs(v.correction) <= 0.5);
  const groups = keyGroups(p);
  assert.deepEqual(
    groups.map((g) => [g.low, g.high]),
    [
      [0, 43],
      [44, 50],
      [51, 57],
      [58, 64],
      [65, 127],
    ],
  );
  const notes = originalPhrase(p, s);
  const seq = slicePattern(p, { ...phraseDefault, count: notes.length });
  const table = keyTable(p);
  notes.forEach((n, i) => {
    assert.equal(keyLayer(table[n.pitch], n.velocity), i);
    assert.equal(keyLayer(table[n.pitch], seq.steps[i][0].velocity), i);
  });
  for (const sr of [8000, 44100, 48000, 96000]) {
    const f = 440 * 2 ** (0.176 / 12);
    const x = sine(f, 0.2, sr);
    const mono = new Float32Array(x.length * 2);
    mono.set(x, x.length);
    const [silence, voice] = inspectTuning([new Float32Array(mono.length), mono], sr, [0, x.length, 2 * x.length]);
    assert.equal(silence, null);
    assert.equal(voice.root, 69);
    assert.ok(Math.abs(voice.correction + 17.6) < 0.2);
  }
});
test('sampler velocity layers, repeated takes and live audition agree across seek and project round trip', async () => {
  const source = makeSample('Two strikes', rate, [
    Float32Array.from({ length: 2 * n }, (_, i) => (i < n ? 0.25 : -0.35)),
  ]);
  const first = { ...note(60, 0.05), start: 0 },
    second = { ...note(60, 0.05), start: 0.1 };
  const setup: Partial<SamplerPatch> = {
    end: source.frames,
    mode: 'zones',
    slices: [0, n].map((frame) => ({ ...sliceAt(frame), root: 60 })),
    layers: 'cycle',
  };
  const i = instrument(setup, [second, first], source);
  const [full] = render(i, 2 * n);
  assert.ok(full[45] > 0 && full[45 + n] < 0);
  assert.deepEqual(render(i, 100, n + 140)[0], full.slice(n + 140, n + 240));
  const sampler = new Sampler(rate);
  sampler.configure(i);
  const hit = (auditionCut?: number) => {
    const l = new Float64Array(128),
      r = new Float64Array(128);
    sampler.play({ type: 'panic', pitch: 0, velocity: 0, id: 'p' });
    sampler.play({ type: 'on', pitch: 60, velocity: 60, id: 'hit', auditionCut });
    sampler.render(l, r, 3 * n, 128);
    return l[127];
  };
  assert.ok(hit() > 0);
  assert.ok(hit(0) > 0);
  assert.ok(hit() < 0);
  assert.ok(hit() > 0);
  const soft = instrument(
    { ...setup, layers: 'velocity' },
    [
      { ...first, velocity: 64 },
      { ...second, velocity: 65 },
    ],
    source,
  );
  assert.deepEqual(render(soft, n * 2, 0, 93)[0], full);
  const p = newProject(),
    t = newTrack('instrument', 1);
  t.instrument = i;
  p.tracks.unshift(t);
  const file = await archive(p, new Map(), 'Layered', signal, () => {});
  const { project } = await readArchive(file, signal, () => {});
  assert.deepEqual(render(project.tracks[0].instrument, n * 2)[0], full);
});

test('incremental sampler edits are sample-identical to sorting and scheduling from scratch', () => {
  for (const layers of ['velocity', 'cycle'] as const) {
    const { sample, sampler } = factorySample('tines');
    const patch: Partial<SamplerPatch> = { ...sampler, layers, attack: 0, voices: 8, release: 30 };
    let notes = Array.from({ length: 256 }, (_, i) => ({
      ...note(38 + (i % 36), 0.1),
      start: 0.4 * i,
      velocity: 32 + (i % 80),
    }));
    const fast = new Sampler(rate);
    fast.configure(instrument(patch, notes, sample));
    const mid = 124;
    for (const edit of [
      { velocity: 127 },
      { pitch: 65 },
      { duration: 3.55 },
      { start: notes[mid - 1].start },
      { start: notes[mid - 2].start - 0.005 },
      { start: notes[mid].start },
      { duration: 0.1 },
    ]) {
      notes = spliceItems(notes, mid, mid + 1, [{ ...notes[mid], ...edit }]);
      const state = instrument(patch, notes, sample);
      fast.configure(state);
      for (const base of [notes[mid].start + 0.04, notes[mid + 2].start + 0.13, notes[mid + 12].start + 0.012]) {
        fast.seek();
        const at = Math.round(base * rate);
        const l = new Float64Array(128),
          r = new Float64Array(128);
        fast.render(l, r, at, 128);
        assert.deepEqual([l, r], render(state, 128, at));
      }
    }
  }
});

test('seeking a sampled one-shot follows its earlier bend and does not discard a slow attack', () => {
  const state = instrument({ trigger: 'once' }, [
    {
      ...note(),
      expression: [
        { at: 0, bend: -12, modulation: 0 },
        { at: 0.8, bend: 0, modulation: 0 },
      ],
    },
  ]);
  const expected = render(state, 6700)[0].slice(5301);
  assert.ok(rms(expected) > 0.6);
  assert.deepEqual(render(state, 1399, 5301)[0], expected);
});

test('seeking a loop follows its recorded bend, wheel and vibrato at the original control clock', () => {
  for (const loop of ['forward', 'bounce'] as const) {
    const state = instrument(
      {
        loop,
        loopIn: 470,
        loopOut: 2480,
        crossfade: 4.2,
        reverse: loop === 'forward',
        vibrato: 96,
        wheel: 199,
        rate: 3.7,
      },
      [
        {
          ...note(64, 2),
          expression: [
            { at: 0.25512, bend: 2, modulation: 75 },
            { at: 0.613, bend: -1.35, modulation: 127 },
          ],
        },
      ],
    );
    const expected = render(state, 89000)[0];
    for (const start of [301, 36000, 88501]) {
      const other = render(state, 480, start, 57)[0];
      const diff = rms(other.map((v, i) => v - expected[start + i]));
      assert.ok(diff < 0.00001, loop + ' RMS error ' + diff);
    }
  }
});

test('seeking a sustained sampled note integrates monophonic glide and pitch automation', () => {
  for (const vibrato of [0, 121]) {
    const state = instrument({ loop: 'bounce', vibrato, glide: 330, voices: 1, loopIn: 100, loopOut: 4070 }, [
      note(57, 1.5),
      { ...note(60, 3.1), start: 0.056 },
    ]);
    for (const tune of [false, true]) {
      const engine = new Sampler(rate);
      engine.configure(
        state,
        tune
          ? {
              'sampler.tune': [
                { time: 0, value: -7 },
                { time: 0.67246, value: 14 },
                { time: 1.0031, value: -3 },
                { time: 2.57, value: 1 },
              ],
            }
          : {},
      );
      const full = new Float64Array(143000);
      engine.render(full, new Float64Array(full.length), 0, full.length);
      for (const start of [8333, 72149, 130000]) {
        const other = new Float64Array(1000);
        engine.seek();
        engine.render(other, new Float64Array(other.length), start, other.length);
        const diff = rms(other.map((v, i) => v - full[start + i]));
        assert.ok(diff < 0.00001, 'seek ' + start + ' automation ' + tune + ' RMS error ' + diff);
      }
    }
  }
});

test('dense transpose automation can seek in the middle of ticks and updates after a ramp edit', () => {
  const state = instrument({ loop: 'forward', crossfade: 2, loopIn: 112, loopOut: 4700 }, [
    { ...note(63, 4), start: 0.0321 },
    { ...note(58, 4), start: 0.1758 },
  ]);
  const engine = new Sampler(rate);
  for (const size of [900, 322]) {
    const points = Array.from({ length: size }, (_, i) => ({
      time: (i * 3.91) / size,
      value: 10 * Math.sin(i * 0.294),
    }));
    engine.configure(state, { 'sampler.tune': points });
    engine.seek();
    const full = new Float64Array(191000);
    engine.render(full, new Float64Array(full.length), 0, full.length);
    for (const start of [5123, 28135, 141133, 185981]) {
      const other = new Float64Array(1900);
      engine.seek();
      engine.render(other, new Float64Array(other.length), start, other.length);
      const diff = rms(other.map((v, i) => v - full[start + i]));
      assert.ok(diff < 0.00001, 'seek ' + start + ' RMS error ' + diff);
    }
  }
});

test('building a multi-source instrument keeps adjacent cuts isolated, upgrades mono and maps layers', async () => {
  assert.equal(namedKey('DX_C#3_C3.wav'), 49);
  assert.equal(namedKey('Db3 pp.wav'), 49);
  assert.equal(namedKey('Samples/B♭1_take3.flac'), 34);
  assert.equal(namedKey('C-1 soft.aif'), 0);
  assert.equal(namedKey('A room 14.wav'), undefined);
  const first = sine(440, 0.18, 44100),
    second = sine(330, 0.235),
    third = sine(660, 0.235);
  const pieces = [
    { name: 'A4_soft.wav', rate: 44100, planes: [first] },
    { name: 'A4 loud.wav', rate, planes: [second, third] },
    { name: 'quiet.wav', rate: 22050, planes: [new Float32Array(5954)] },
  ];
  const { sample, slices } = assemble({ kind: 'assemble', name: 'Piano', pieces, mode: 'zones', roots: 'label' });
  assert.equal(sample.rate, 48000);
  assert.equal(sample.channels, 2);
  assert.deepEqual(
    slices.map((s) => s.root),
    [69, 69, 62],
  );
  assert.deepEqual(
    slices.map((s) => s.frame),
    [0, 8640, 19920],
  );
  assert.deepEqual(sample.planes[0].slice(0, 8640), sample.planes[1].slice(0, 8640));
  assert.deepEqual(sample.planes[0].slice(8640, 19920), second);
  assert.deepEqual(sample.planes[1].slice(8640, 19920), third);
  assert.equal(
    sample.planes[0].slice(19920).some((x) => x !== 0),
    false,
  );
  const delta = sample.planes[0].slice(0, 8640).map((v, i) => v - Math.sin((2 * Math.PI * 440 * i) / rate));
  assert.ok(rms(Float64Array.from(delta.slice(48, -48))) < 0.00003);
  const { slices: learned } = assemble({ kind: 'assemble', name: 'Learned', pieces, mode: 'zones', roots: 'listen' });
  assert.equal(learned[0].root, 69);
  const t = newTrack('instrument', 1);
  t.instrument = instrument({ ...samplerPreset('mapped', sample), slices }, [], sample);
  const project = newProject();
  project.tracks.unshift(t);
  const file = await archive(project, new Map(), 'Test', signal, () => {});
  const data = await readArchive(file, signal, () => {});
  assert.equal(data.project.tracks[0].instrument.sampler.slices[1].label, 'A4 loud.wav');
  assert.throws(() =>
    assemble({ kind: 'assemble', name: 'Invalid', pieces: Array(65).fill(pieces[1]), mode: 'slices', roots: 'step' }),
  );
});

test('per-pad and sampler controls map to playable, bounded and restorable lanes', async () => {
  const t = newTrack('instrument', 1);
  t.instrument = instrument({ mode: 'zones', slices: [sliceAt(0), sliceAt(1500)] });
  const params = automationParameters(t, t.mix).filter((p) => p.key.startsWith('sampler.'));
  assert.equal(params.length, 44);
  for (const p of params) {
    assert.ok(validLane(p.key, [{ time: 0, value: p.value }], t), p.key);
    const curve = [
      { time: 0, value: p.min },
      { time: 0.25, value: p.max },
    ];
    assert.ok(validLane(p.key, curve, t), p.key);
    assert.ok(!validLane(p.key, [{ time: 0, value: p.max + 1 }], t));
    if (p.discrete || p.toggle) assert.ok(!validLane(p.key, [{ time: 0, value: p.min + 0.25 }], t));
    t.mix.curves[p.key] = curve;
  }
  assert.ok(!validLane('sampler.pad.65.gain', [], t));
  assert.ok(!validLane('sampler.pad.01.reverse', [], t));
  const project = newProject();
  project.tracks.unshift(t);
  const archive1 = await archive(project, new Map(), 'Pad controls', signal, () => {});
  const restored = await readArchive(archive1, signal, () => {});
  assert.deepEqual(restored.project.tracks[0].mix.curves, t.mix.curves);
  t.instrument.sampler = { ...t.instrument.sampler, mode: 'keys' };
  assert.ok(automationParameters(t, t.mix).some((p) => p.key === 'sampler.pad.2.length'));
});

const startAt = (frame: number, value: number) => ({ time: frame / rate, value });
test('a one-shot holds reverse and length through the note, including when seeking and rendering two simultaneous pads', () => {
  const p = instrument({ mode: 'slices', slices: [sliceAt(0), sliceAt(2400)], trigger: 'once' }, [
    note(36, 0.001),
    note(37, 0.001),
    { ...note(36, 0.001), start: 3000 / rate },
  ]);
  const curves = {
    'sampler.pad.1.reverse': [startAt(0, 1), startAt(512, 0)],
    'sampler.pad.1.length': [startAt(0, 50), startAt(2400, 100)],
    'sampler.pad.1.pan': [startAt(0, -100)],
    'sampler.pad.2.pan': [startAt(0, 100)],
  };
  const [l, r] = render(p, 6000, 0, 117, curves);
  assert.deepEqual(render(p, 6000, 0, 2048, curves), [l, r]);
  assert.deepEqual(render(p, 500, 580, 16, curves), [l.slice(580, 1080), r.slice(580, 1080)]);
  for (let i = 0; i < 2400; i++) {
    assert.ok(Math.abs(l[i] - (i < 1200 ? source.planes[0][1199 - i] : 0)) < 1e-10);
    assert.ok(Math.abs(r[i] - source.planes[1][2400 + i]) < 1e-10);
    assert.ok(Math.abs(l[3000 + i] - source.planes[0][i]) < 1e-10);
  }
  assert.equal(instrumentEnd(p, curves), 5400 / rate);
});
test('trigger, loop and root are latched at onset. Gates and one-shots survive seeks and have correct tails', () => {
  const p = instrument({ loopIn: 0, loopOut: n }, [note(60, 0.26), { ...note(60, 0.01), start: 0.27 }]);
  const curves = {
    'sampler.loop': [startAt(0, 1), startAt(512, 0)],
    'sampler.trigger': [startAt(0, 0), startAt(512, 1)],
    'sampler.root': [startAt(0, 60), startAt(512, 72)],
  };
  assert.ok(Math.abs(instrumentEnd(p, curves) - 0.47) < 1e-10);
  const [l] = render(p, rate / 2, 0, 256, curves);
  assert.ok(rms(l.slice(8000, 9000)) > 0.6);
  assert.ok(rms(l.slice(20000, 21000)) > 0.6);
  assert.equal(rms(l.slice(22600)), 0);
  for (const pos of [1500, 18800]) assert.deepEqual(render(p, 512, pos, 72, curves)[0], l.slice(pos, pos + 512));
});
test('filter switching and pad gain changes are smooth, channel independent and do not mutate sample data', () => {
  const sample = makeSample('Constant', rate, [new Float32Array(n).fill(0.8)]);
  const p = instrument({ cutoff: 200, mode: 'slices' }, [note(36)], sample);
  const curves = {
    'sampler.filter': [startAt(0, 0), startAt(384, 2), startAt(2400, 0)],
    'sampler.pad.1.gain': [startAt(0, 0), startAt(2600, 0), startAt(2601, -30)],
  };
  const [l, r] = render(p, 4000, 0, 251, curves);
  assert.deepEqual(l, r);
  assert.deepEqual(render(p, 4000, 0, 37, curves)[0], l);
  assert.equal(p.sampler.slices[0].gain, 0);
  assert.equal(p.sampler.filter, 'off');
  assert.ok(Math.abs(l[600]) < 0.05);
  assert.ok(Math.abs(l[2520]) > 0.79);
  assert.ok(Math.abs(l[3000]) < 0.03);
  for (let i = 1; i < l.length; i++) assert.ok(Math.abs(l[i] - l[i - 1]) < 0.04, i + ' ' + l[i]);
});

test('sample start, end and loop markers hold at note-on with sample accurate jumps, velocity and reverse', () => {
  const p = instrument({ trigger: 'once' }, [note(60, 0.001), { ...note(60, 0.001), start: 0.1 }]);
  const curves = {
    'sampler.start': [startAt(0, 0.01), startAt(5, 0.06)],
    'sampler.end': [startAt(0, 0.02), startAt(5, 0.09)],
    'sampler.reverse': [startAt(0, 0), startAt(5, 1)],
  };
  const [l, r] = render(p, 7200, 0, 111, curves);
  assert.deepEqual(Float32Array.from(l.slice(0, 480)), source.planes[0].slice(480, 960));
  assert.equal(rms(l.slice(480, n)), 0);
  assert.deepEqual(Float32Array.from(r.slice(n, n + 1440)), source.planes[1].slice(2880, 4320).reverse());
  assert.deepEqual(render(p, 450, 4937, 33, curves)[0], l.slice(4937, 5387));
  assert.ok(Math.abs(instrumentEnd(p, curves) - 0.13) < 1e-9);
  const loop = instrument({ trigger: 'gate', loop: 'forward', crossfade: 0 });
  const cycle = {
    'sampler.loopIn': [startAt(0, 0.025), startAt(100, 0.03)],
    'sampler.loopOut': [startAt(0, 0.05), startAt(100, 0.095)],
  };
  const [out] = render(loop, 4600, 0, 107, cycle);
  assert.deepEqual(out.slice(1200, 2400), out.slice(2400, 3600));
  assert.deepEqual(render(loop, 300, 3187, 87, cycle)[0], out.slice(3187, 3487));
});
test('sample automation uses source rate and bounds crossed or out-of-source markers', () => {
  const sr = 44100;
  const s = makeSample('A', sr, [sine(510, 0.1, sr)]);
  const p = instrument({ ...samplerPreset('clean', s), trigger: 'once' }, [note(60, 0.001)], s);
  const read = (start: number, end: number, loopIn: number, loopOut: number) => ({
    'sampler.start': [startAt(0, start)],
    'sampler.end': [startAt(0, end)],
    'sampler.loopIn': [startAt(0, loopIn)],
    'sampler.loopOut': [startAt(0, loopOut)],
  });
  const v = read(0.02, 0.05, 0.03, 0.04);
  const actual = windowAt(p.sampler, s, v, 0, {} as SampleWindow);
  assert.deepEqual(actual, { start: 882, end: 2205, loopIn: 1323, loopOut: 1764 });
  assert.deepEqual(render(p, 3600, 0, 128, v), render({ ...p, sampler: { ...p.sampler, ...actual } }, 3600));
  const crossed = read(1, 0.05, 2, 0.01);
  const cut = windowAt(p.sampler, s, crossed, 0, {} as SampleWindow);
  assert.deepEqual(cut, { start: 4409, end: 4410, loopIn: 4409, loopOut: 4410 });
  assert.ok(render(p, 32, 0, 12, crossed)[0].every(Number.isFinite));
});
