import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  voiceProgression,
  composeDegrees,
  progressionDefault,
  traditions,
  patterns,
  colours,
  progressionNotes,
  chordInfo,
} from './progression';
import {
  chordDefault,
  chordVoices,
  scales,
  performedNotes,
  shiftPerformance,
  patternEnd,
  type Chords,
  type Scale,
} from './midiDevices';
import { newProject, newTrack } from './model';
import { midiDevicesSchema } from './midiDevicesSchema';
import { buildPlan } from './graph';
import { Mixer } from './render';
import { archive, readArchive } from './project';

const base: Chords = { ...chordDefault, mode: 'progression', progression: progressionDefault };
const all = <T extends object>(obj: T) => Object.keys(obj) as (keyof T)[];
test('harmonic bridges respect pins, meter-independent durations, seed and cadence constraints across scales', () => {
  for (const scale of all(scales))
    for (const style of all(traditions)) {
      const p = {
        ...progressionDefault,
        style,
        ending: 'home' as const,
        locks: [1, 4],
        degrees: [0, 3, 0, 0, 2, 0, 0, 0],
      };
      const found = new Set<string>();
      for (let seed = 510; seed < 526; seed++) {
        const d = composeDegrees({ ...p, seed }, scale);
        assert.equal(d[0], 0);
        assert.equal(d[1], 3);
        assert.equal(d[4], 2);
        assert.deepEqual(d.slice(-2), [4, 0]);
        assert.ok(d.every((n) => n >= 0 && n < 7));
        assert.deepEqual(d, composeDegrees({ ...p, seed }, scale));
        found.add(d.join());
      }
      assert.ok(found.size > 1);
      assert.equal(composeDegrees({ ...p, ending: 'half' }, scale).at(-1), 4);
    }
});
test('diatonic labels, inversions and ranges match their scheduled notes even at extreme registers', () => {
  assert.equal(chordInfo(0, 'major', 4, 'seventh').name, 'G7');
  assert.equal(chordInfo(0, 'major', 6, 'seventh').name, 'Bø7');
  assert.equal(chordInfo(0, 'major', 1, 'seventh').name, 'Dm7');
  assert.equal(chordInfo(2, 'minor', 0, 'triad').name, 'Dm');
  for (const scale of all(scales))
    for (const colour of all(colours))
      for (const spread of [0, 1, 2])
        for (const centre of [43, 81]) {
          const p = { ...progressionDefault, centre, spread, colour, degrees: [0, 1, 2, 3, 4, 5, 6], repeats: 1 };
          const c = { ...base, key: 11, scale, progression: p };
          const voiced = voiceProgression(c);
          const notes = progressionNotes(c, 120);
          for (const [i, v] of voiced.entries()) {
            assert.deepEqual(v.pitches.map((x) => x % 12).sort(), v.notes.map((x) => x % 12).sort());
            assert.ok(v.pitches.every((n, j) => n >= 21 && n <= 108 && (!j || n > v.pitches[j - 1])));
            assert.deepEqual(
              v.pitches,
              notes.filter((n) => Math.floor(n.start / 2) === i).map((n) => n.pitch),
            );
          }
        }
});
test('strong voice leading reduces total motion including the loop transition', () => {
  const movement = (scale: Scale, leading: number, seed: number) => {
    const p = { ...progressionDefault, leading, seed };
    const rows = voiceProgression({ ...base, scale, progression: { ...p, degrees: composeDegrees(p, scale, 8) } });
    return rows.reduce(
      (sum, r, i) => sum + r.pitches.reduce((s, n, j) => s + Math.abs(rows[(i + 1) % rows.length].pitches[j] - n), 0),
      0,
    );
  };
  let raw = 0,
    smooth = 0;
  for (const s of all(scales))
    for (let seed = 0; seed < 8; seed++) {
      raw += movement(s, 0, seed);
      smooth += movement(s, 100, seed);
    }
  assert.ok(smooth < raw * 0.8, 'motion ' + smooth + ' vs ' + raw);
});
test('both chord modes preserve keys, disabled devices, timeline moves and expression', () => {
  const t = newTrack('instrument', 1);
  const tempo = { bpm: 195, beats: 3 };
  for (const rhythm of all(patterns)) {
    const p = { ...progressionDefault, start: 1.5, rhythm, beats: 0.5, strum: -100 };
    const chords = { ...base, progression: p };
    t.midiDevices = { recorded: true, chords };
    const n = performedNotes(t, tempo);
    assert.ok(n.length > 0 && n.every((v, i) => v.duration > 0 && (!i || n[i - 1].start <= v.start)));
    assert.equal(new Set(n.map((n) => n.id)).size, n.length);
    assert.equal(patternEnd(t.midiDevices, tempo.bpm), 1.5 + 240 / tempo.bpm);
    assert.deepEqual(chordVoices(61, 82, chords), [{ pitch: 61, velocity: 82 }]);
    assert.equal(chordVoices(61, 82, { ...chords, mode: 'manual' }).length, 3);
    const moved = performedNotes({ ...t, ...shiftPerformance(t, 1, tempo) }, tempo);
    assert.ok(n.every((v, i) => Math.abs(v.start + 1 - moved[i].start) < 1e-8));
    assert.equal(
      performedNotes({ ...t, midiDevices: { recorded: true, chords: { ...chords, enabled: false } } }, tempo).length,
      0,
    );
  }
});
test('a progression can start playback in an empty project and survives a lossless save and reload', async () => {
  const p = newProject();
  const t = newTrack('instrument', 1);
  t.midiDevices = { recorded: true, chords: base };
  p.tracks.unshift(t);
  const h = new AbortController().signal;
  const view = buildPlan(p, new Map(), 48000);
  assert.ok(view.frames > 48000 * 8);
  const m = new Mixer(view, new Map());
  m.process(0, 128);
  m.process(128, 128);
  assert.ok(m.master.left.some((x) => Math.abs(x) > 1e-5));
  const file = await archive(p, new Map(), 'Chord sketch', h, () => {});
  const restored = await readArchive(file as File, h, () => {});
  assert.deepEqual(performedNotes(restored.project.tracks[0], p), performedNotes(t, p));
  for (const params of [{ degrees: [0, 10] }, { locks: [5] }, { beats: 0 }, { centre: 22 }, { repeats: 1e9 }]) {
    assert.equal(
      midiDevicesSchema.safeParse({
        recorded: true,
        chords: { ...base, progression: { ...progressionDefault, ...params } },
      }).success,
      false,
    );
  }
});
