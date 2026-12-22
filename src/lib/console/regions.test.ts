import { archive, validateSessionHeader } from './project';
import { Mixer } from './render';
import { splitClip, type Project } from './model';
import { neededMedia } from './graph';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newClip, newProject, newTrack, clipLength, type Library } from './model';
import { PcmAudio } from '../dsp/pcm';
import { pasteRegion, splitRegion } from './regions';
import { newWarp } from './timing';
import { buildPlan } from './graph';

function fixture() {
  const p = newProject();
  const t = newTrack('audio', 1),
    other = newTrack('audio', 2),
    keys = newTrack('instrument', 1),
    aux = newTrack('aux', 1);
  keys.instrument.notes.push({
    id: crypto.randomUUID(),
    start: 1,
    duration: 6,
    pitch: 60,
    velocity: 97,
    expression: [
      { at: 0.1, bend: 0.2, modulation: 50 },
      { at: 0.5, bend: -0.7, modulation: 12 },
    ],
  });
  p.tracks.unshift(t, keys, other, aux);
  p.clips.push({ ...newClip(t.id, 1, 1), warp: { ...newWarp(0.5, 4), percent: 150 } }, newClip(other.id, 1, 2));
  p.range = { start: 0.1, end: 0.5 };
  p.loop = true;
  const r = { start: 2, end: 6, tracks: [t.id, keys.id, aux.id] };
  const buffer = PcmAudio.fromChannels([new Float32Array(240000)], 48000);
  const lib: Library = new Map([[1, { id: 1, name: 'test', version: 'initial', color: '#123456', buffer }]]);
  return { p, t, keys, other, aux, r, lib };
}

test('splitting the edit region preserves the playback range, other tracks, clip envelope clock and MIDI expression', () => {
  const { p, t, keys, r, lib } = fixture();
  const { project, selected } = splitRegion(p, lib, r, 'split');
  assert.deepEqual(project.range, p.range);
  assert.ok(project.loop);
  assert.equal(project.clips.at(-1), p.clips.at(-1));
  assert.equal(project.tracks.at(-2), p.tracks.at(-2));
  assert.deepEqual(selected, [p.clips[0].id]);
  const clips = project.clips.filter((c) => c.track === t.id);
  assert.deepEqual(
    clips.map((c) => [c.start, clipLength(c, lib), c.offset]),
    [
      [1, 1, 0],
      [2, 4, 1],
      [6, 1, 5],
    ],
  );
  assert.ok(clips.every((c) => c.warp === p.clips[0].warp));
  const notes = project.tracks.find((t) => t.id === keys.id).instrument.notes;
  assert.deepEqual(
    notes.map((n) => [n.start, n.duration]),
    [
      [1, 1],
      [2, 4],
      [6, 1],
    ],
  );
  assert.deepEqual(notes[1].expression, [
    { at: 0, bend: 0.2, modulation: 50 },
    { at: 0.5, bend: -0.7, modulation: 12 },
  ]);
  assert.deepEqual(notes[2].expression, [{ at: 0, bend: -0.7, modulation: 12 }]);
  assert.equal(new Set(notes.map((n) => n.id)).size, 3);
  assert.equal(buildPlan(p, lib, 48000).frames, buildPlan(project, lib, 48000).frames);
});

test('a cross-track region cut creates a real gap, paste retains lead-in and never shifts existing clips or the loop', () => {
  const { p, t, keys, r, lib } = fixture();
  const { project, copy } = splitRegion(p, lib, { ...r, start: 0 }, 'delete');
  assert.equal(project.clips.length, 2);
  assert.equal(project.clips[0].start, 6);
  assert.equal(project.tracks[1].instrument.notes.length, 1);
  assert.equal(project.tracks[1].instrument.notes[0].start, 6);
  assert.equal(p.clips[0].start, 1);
  const pasted = pasteRegion(project, lib, copy, 10);
  assert.deepEqual(pasted.region, { start: 10, end: 16, tracks: [t.id, keys.id] });
  assert.equal(pasted.project.clips.at(-1).start, 11);
  assert.equal(pasted.project.tracks[1].instrument.notes.at(-1).start, 11);
  assert.deepEqual(pasted.project.range, p.range);
  assert.throws(() => pasteRegion(p, lib, copy, 86400), /24-hour/);
});
test('copy and paste can target another compatible track and reject stale sources', () => {
  const { p, t, r, lib, other } = fixture();
  const { project, copy } = splitRegion(p, lib, { ...r, tracks: [t.id] }, 'copy');
  assert.equal(project, p);
  assert.equal(pasteRegion(p, lib, copy, 5, other.id).project.clips.at(-1).track, other.id);
  assert.throws(() => pasteRegion(p, new Map(), copy, 3), /available audio/);
});

test('splitting and pasting a slice through overlapping fades preserves the original envelope down to the sample', () => {
  const { t, lib } = fixture();
  const p = newProject();
  p.tracks.unshift(t);
  const clip = { ...newClip(t.id, 1, 0), fadeIn: 2.8, fadeOut: 4.1 };
  p.clips.push(clip);
  const read = (project: typeof p) => {
    const m = new Mixer(buildPlan(project, lib, 48000), new Map([[1, [new Float32Array(240000).fill(0.5)]]]), 113);
    const out = new Float64Array(240000);
    for (let i = 0; i < out.length; i += 113) {
      const n = Math.min(113, out.length - i);
      m.process(i, n);
      out.set(m.master.left.subarray(0, n), i);
    }
    return out;
  };
  const reference = read(p);
  const first = splitClip(p, lib, clip.id, 0.2500017);
  const region = { start: 1.3456, end: 2.000005, tracks: [t.id] };
  const { project } = splitRegion(first, lib, region, 'split');
  const rendered = read(project);
  assert.equal(
    rendered.findIndex((x, i) => x !== reference[i]),
    -1,
  );
  const { copy } = splitRegion(project, lib, { start: 1.5, end: 1.75, tracks: [t.id] }, 'copy');
  const excerpt = pasteRegion({ ...p, clips: [] }, lib, copy, 0);
  const preview = read(excerpt.project);
  assert.deepEqual(preview.slice(0, 12000), reference.slice(72000, 84000));
});

test('loading a session interns split warp recipes, preserving the original media count and saved fade phases', async () => {
  const { p, lib, t } = fixture();
  p.clips = [{ ...p.clips[0], fadeIn: 3, fadeOut: 3.25 }];
  const edit = splitRegion(p, lib, { start: 2, end: 6, tracks: [t.id] }, 'split');
  const file = await archive(edit.project, lib, 'Fragments', new AbortController().signal, () => {});
  const bytes = await file.arrayBuffer();
  const length = new DataView(bytes).getUint32(8, true);
  const header = JSON.parse(new TextDecoder().decode(bytes.slice(12, length + 12)));
  const { project } = validateSessionHeader(header);
  assert.equal(project.clips.length, 3);
  assert.equal(new Set(project.clips.map((c) => c.warp)).size, 1);
  assert.equal(neededMedia(buildPlan(project as Project, lib, 48000)).size, 1);
  assert.deepEqual(project.clips[1].fadeInPhase, { elapsed: 1, duration: 3 });
  assert.deepEqual(project.clips[1].fadeOutPhase, { elapsed: 1, duration: 3.25 });
});
