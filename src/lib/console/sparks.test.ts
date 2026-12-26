import { test } from 'node:test';
import assert from 'node:assert/strict';
import { asPart, generateSparks, repeatGenerator } from './sparks';
import { melodyDefault, melodyNotes, performedNotes, type Melody } from './midiDevices';
import { drumStyles, drumPitches, parts, bassStyles } from './sparksTypes';
import { midiDevicesSchema } from './midiDevicesSchema';
import { archive, readArchive } from './project';
import { newProject, newTrack } from './model';
import { scalePitch } from './tonality';
import { buildPlan } from './graph';
import { Mixer } from './render';
import { newInstrument } from './instrument';

const tempo = { bpm: 121, beats: 4 };
function play(m: Melody) {
  return melodyNotes(m, tempo);
}
const guide = { name: 'Song', degrees: [0, 3, 5, 4], beats: 2, start: 0 };
const create = (m: Melody) => generateSparks(m, tempo.bpm, tempo.beats);
test('Sparks modes reproduce the same performance for the same seed and edits', () => {
  for (const part of Object.keys(parts) as (keyof typeof parts)[]) {
    const m = asPart({ ...melodyDefault, guide }, part);
    const a = create(m);
    assert.deepEqual(a, create(m));
    assert.notDeepEqual(play(a), play(create({ ...m, seed: m.seed + 1 })));
    assert.ok(midiDevicesSchema.safeParse({ recorded: true, melody: a }).success);
    for (const mode of Object.keys(parts) as (keyof typeof parts)[]) {
      const next = create(asPart(a, mode));
      assert.ok(play(next).length);
      assert.equal(!!next.groove, mode === 'percussion');
      assert.equal(!!next.accents, mode === 'bass');
    }
  }
});
test('bass locks to diatonic roots and the melody obeys its register', () => {
  for (const bassStyle of Object.keys(bassStyles) as (keyof typeof bassStyles)[]) {
    for (let seed = 17; seed < 35; seed++) {
      const m = create({ ...asPart({ ...melodyDefault, guide }, 'bass'), scale: 'minor', bassStyle, seed });
      const notes = play(m);
      for (let i = 0; i < guide.degrees.length; i++) {
        const beat = i * guide.beats;
        const hit = notes.find((n) => Math.abs(n.start - (beat * 60) / tempo.bpm) < 1e-9);
        assert.ok(hit && hit.pitch % 12 === scalePitch(0, 'minor', guide.degrees[i]) % 12);
      }
      assert.ok(m.tokens.every((k) => k >= 0 && k <= 22));
    }
  }
  for (const contour of ['free', 'rise', 'fall', 'arch', 'wave'] as const) {
    const m = create({ ...melodyDefault, guide, contour, span: 2, motif: 75, pull: 85 });
    assert.ok(m.tokens.every((t) => t < 2 || Math.abs(t - 9) <= 2));
  }
});
test('Groove conditions, kit limits, velocity, feel, swing and clock scheduling survive printing', () => {
  const kit = asPart(melodyDefault, 'percussion');
  const styles = new Set<string>();
  let light = 0,
    dense = 0;
  for (const drumStyle of Object.keys(drumStyles) as (keyof typeof drumStyles)[]) {
    const m = create({ ...kit, drumStyle, swing: 75, feel: 100, fill: 90 });
    const rendered = play(m);
    styles.add(JSON.stringify(m.groove));
    assert.equal(rendered.length, m.groove.flat().length * m.repeats);
    assert.ok(
      rendered.every(
        (n, i, all) =>
          n.duration > 0 &&
          drumPitches.includes(n.pitch) &&
          n.velocity >= 1 &&
          n.velocity <= 127 &&
          n.start >= 0 &&
          (!i || all[i - 1].start <= n.start),
      ),
    );
    assert.notDeepEqual(rendered, play({ ...m, feel: 0 }));
    assert.deepEqual(rendered, play({ ...m, transpose: -24 }));
    for (const step of m.groove) {
      assert.ok(step.length <= 3);
      assert.ok(step.filter((h) => h.voice === 2 || h.voice === 3).length <= 1);
    }
    for (let seed = 1; seed < 10; seed++) {
      light += play(create({ ...m, seed, density: 0 })).length;
      dense += play(create({ ...m, seed, density: 4 })).length;
    }
  }
  assert.equal(styles.size, Object.keys(drumStyles).length);
  assert.ok(dense > light * 2);
  const m = create(kit);
  for (const invalid of [
    { groove: [] },
    { groove: m.groove.map(() => [{ voice: 8, velocity: 110, delay: 0 }]) },
    { feel: 101 },
    { accents: [-1] },
    { guide: { ...guide, degrees: [] } },
  ]) {
    assert.equal(midiDevicesSchema.safeParse({ recorded: true, melody: { ...m, ...invalid } }).success, false);
  }
});
test('percussion keeps beat anchors, playable strokes and a valid session on every grid', () => {
  const kit = { ...asPart(melodyDefault, 'percussion'), tokens: Array(64).fill(0), fill: 66, density: 4, anchor: 100 };
  for (const beats of [3, 4, 5, 7]) {
    for (const division of [1, 2, 3, 4, 6, 8]) {
      const m = generateSparks({ ...kit, division }, tempo.bpm, beats);
      assert.ok(midiDevicesSchema.safeParse({ recorded: true, melody: m }).success);
      if (division > 4)
        assert.equal(midiDevicesSchema.safeParse({ recorded: true, melody: { ...m, part: 'melody' } }).success, false);
      for (let i = 0; i < m.groove.length; i++) {
        const group = m.groove[i];
        if (!(i % division)) {
          const expected = ((i / division) % beats) % 2;
          assert.ok(
            group.some((h) => h.voice === expected),
            [beats, division, i].join(' '),
          );
        }
        assert.ok(group.filter((h) => h.voice !== 0).length <= 2);
        assert.ok(group.filter((h) => h.voice >= 2 && h.voice <= 4).length <= 1);
      }
    }
  }
});
test('percussion can isolate its timekeeper and soften or suppress ghost notes independently', () => {
  const kit = { ...asPart(melodyDefault, 'percussion'), tokens: Array(64).fill(0), fill: 0, density: 4, anchor: 100 };
  for (const cymbal of ['hats', 'ride', 'none'] as const) {
    const m = create({ ...kit, cymbal, ghosts: 'off' });
    const voices = new Set(m.groove.flat().map((h) => h.voice));
    assert.equal(voices.has(4), cymbal === 'ride');
    assert.equal(voices.has(2) || voices.has(3), cymbal === 'hats');
    for (let i = 0; i < m.groove.length; i++)
      assert.equal(
        m.groove[i].some((h) => h.voice === 1),
        i % 8 === 4,
      );
  }
  const ghostEnergy = (ghosts: Melody['ghosts']) =>
    create({ ...kit, ghosts })
      .groove.flatMap((group, i) => (i % 8 === 4 ? [] : group))
      .reduce((sum, h) => sum + (h.voice === 1 ? h.velocity : 0), 0);
  assert.ok(ghostEnergy('light') > 0);
  assert.ok(ghostEnergy('light') < ghostEnergy('natural'));
  assert.ok(ghostEnergy('natural') < ghostEnergy('bold'));
});
test('Sparks stores all three parts including polyphonic velocity and timing in an offline project', async () => {
  const p = newProject();
  for (const part of Object.keys(parts) as (keyof typeof parts)[]) {
    const t = newTrack('instrument', p.tracks.length);
    t.instrument = newInstrument(part === 'percussion' ? 'studio' : part === 'bass' ? 'finger' : 'grand');
    t.midiDevices = { recorded: true, melody: create(asPart({ ...melodyDefault, guide }, part)) };
    p.tracks.unshift(t);
  }
  const signal = new AbortController().signal;
  const file = await archive(p, new Map(), 'Sparks', signal, () => {});
  const { project } = await readArchive(file as File, signal, () => {});
  for (let i = 0; i < 3; i++) assert.deepEqual(performedNotes(project.tracks[i], p), performedNotes(p.tracks[i], p));
  const plan = buildPlan(project, new Map(), 48000);
  const mix = new Mixer(plan, new Map());
  let peak = 0;
  for (let i = 0; i < 60; i++) {
    mix.process(i * 128, 128);
    for (const s of mix.master.left) peak = Math.max(peak, Math.abs(s));
  }
  assert.ok(Number.isFinite(peak) && peak > 0.01);
});

test('cached Sparks repeats use the same notes, expression and drums as fresh generation, including changing prompts', () => {
  const notes = Array.from({ length: 160 }, (_, i) => ({
    id: 'n' + i,
    pitch: i % 4 ? 42 + ((i * 13) % 47) : 36,
    start: i * 0.09,
    duration: i === 159 ? 0.7 : 0.21,
    velocity: 90,
  }));
  for (const part of Object.keys(parts) as (keyof typeof parts)[]) {
    for (const beats of [3, 5]) {
      const m: Melody = { ...asPart(melodyDefault, part), prompt: 'recorded', tokens: Array(32).fill(0), guide };
      const cue = repeatGenerator(m, 113, beats, notes);
      for (let i = 0; i < 15; i++) {
        const settings: Melody = {
          ...m,
          seed: i * 273 + 1,
          density: i % 5,
          temperature: 27 + i * 9,
          fill: i * 7,
          drumStyle: i % 3 ? 'funk' : 'jazz',
        };
        assert.deepEqual(cue(settings), generateSparks(settings, 113, beats, notes));
      }
      const other = notes.slice(0, 12);
      assert.deepEqual(repeatGenerator(m, 113, beats, other)(m), generateSparks(m, 113, beats, other));
      assert.deepEqual(cue(m), generateSparks(m, 113, beats, notes));
    }
  }
});
