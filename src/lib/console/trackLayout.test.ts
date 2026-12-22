import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newProject, newTrack, addTrack, removeTrack, MASTER, type Library } from './model';
import { displayedTracks, moveLane, resizeLane, rowPixels, resetLaneSizes } from './trackLayout';
import { revisionOf, sessionPlan } from './graph';
import { archive, readArchive, validateSessionHeader } from './project';

test('presentation order, including a repositioned master, does not change summation, routing or print validity', async () => {
  const lib: Library = new Map();
  const a = newTrack('audio', 1),
    b = newTrack('audio', 2),
    bus = newTrack('bus', 1);
  a.output = bus.id;
  const original = addTrack(addTrack(addTrack(newProject(), a), b), bus);
  const initial = sessionPlan(original, lib, 48000);
  const version = revisionOf(initial, lib, MASTER);
  const order = moveLane(moveLane(original, b.id, a.id, false), MASTER, b.id, false);
  const p = resizeLane(order, b.id, 2.5);
  assert.equal(p.tracks, original.tracks);
  assert.deepEqual(
    displayedTracks(p).map((t) => t.id),
    [MASTER, b.id, a.id, bus.id],
  );
  assert.deepEqual(
    displayedTracks(original).map((t) => t.id),
    [a.id, b.id, bus.id, MASTER],
  );
  assert.equal(moveLane(p, b.id, a.id, false), p);
  assert.equal(moveLane(p, b.id, b.id, true), p);
  assert.equal(moveLane(p, b.id, 'missing', true), p);
  assert.equal(sessionPlan(p, lib, 48000), initial);
  assert.equal(revisionOf(initial, lib, MASTER), version);
  assert.equal(sessionPlan(original, lib, 48000), initial);
  const signal = new AbortController().signal,
    progress = () => {};
  const blob = await archive(p, lib, 'Layout', signal, progress);
  const { project } = await readArchive(blob, signal, progress);
  assert.deepEqual(project.trackOrder, p.trackOrder);
  assert.deepEqual(project.trackSizes, p.trackSizes);
  assert.equal(project.tracks[0].output, bus.id);
  assert.equal(project.tracks.at(-1).id, MASTER);
  const aux = newTrack('aux', 1);
  const after = removeTrack(addTrack(project, aux), b.id);
  assert.deepEqual(
    displayedTracks(after).map((t) => t.id),
    [MASTER, a.id, bus.id, aux.id],
  );
  assert.equal(after.trackSizes, undefined);
  assert.equal(resetLaneSizes(p).trackSizes, undefined);
  const verify = (patch: object) =>
    validateSessionHeader({ title: 'Layout', project: { ...p, ...patch }, documents: [] });
  assert.throws(() => verify({ trackOrder: [a.id, a.id, bus.id, MASTER] }));
  assert.throws(() => verify({ trackOrder: [a.id, b.id, bus.id, crypto.randomUUID()] }));
  assert.throws(() => verify({ trackSizes: { [crypto.randomUUID()]: 1 } }));
  assert.throws(() => verify({ trackSizes: { [a.id]: 0 } }));
  assert.doesNotThrow(() => verify({ trackSizes: undefined, trackOrder: undefined }));
});

test('individual track scales follow global zoom, respect control heights and can be reset independently', () => {
  const a = newTrack('audio', 1),
    b = newTrack('audio', 2);
  const p = resizeLane(resizeLane(addTrack(addTrack(newProject(), a), b), a.id, 1.5), b.id, 0.7);
  assert.equal(rowPixels(100, p.trackSizes[a.id], 54), 150);
  assert.equal(rowPixels(180, p.trackSizes[a.id], 54), 270);
  assert.equal(rowPixels(120, p.trackSizes[b.id], 90), 90);
  assert.equal(rowPixels(120, p.trackSizes[b.id], 54), 84);
  assert.equal(rowPixels(380, p.trackSizes[a.id], 54), 400);
  const one = resizeLane(p, a.id);
  assert.equal(rowPixels(79, one.trackSizes[a.id], 54), 79);
  assert.equal(one.trackSizes[b.id], 0.7);
  assert.equal(resetLaneSizes(one).trackSizes, undefined);
  const added = newTrack('aux', 1);
  const extra = addTrack(moveLane(p, b.id, a.id, false), added);
  assert.deepEqual(extra.trackOrder, [b.id, a.id, added.id, MASTER]);
});
