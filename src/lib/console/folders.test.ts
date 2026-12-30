import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MASTER, newProject, newTrack, addTrack, removeTrack, changeTrack, type Project } from './model';
import { displayedTracks, moveLane } from './trackLayout';
import { createFolder, editFolder, assignFolder, ungroup, arrangementRows } from './folders';
import { validGroups } from './folderOrder';
import { sessionPlan } from './graph';
import { archive, readArchive, validateSessionHeader, mixerTemplate } from './project';

function session() {
  const a = newTrack('audio', 1),
    b = newTrack('instrument', 1),
    c = newTrack('audio', 2),
    aux = newTrack('aux', 1),
    bus = newTrack('bus', 1);
  const p = newProject();
  a.output = b.output = bus.id;
  a.sends = [{ to: aux.id, gain: -12, pre: false }];
  p.tracks.unshift(a, b, c, bus, aux);
  return { a, b, c, aux, bus, p };
}
const verify = (project: Project) => validateSessionHeader({ title: 'Test', project, documents: [] });
test('a visual folder reorders and folds as one block, preserving both mixer access and processing', () => {
  const { p, a, b, c, bus } = session();
  const lib = new Map();
  const before = sessionPlan(p, lib, 48000);
  const { project, folder } = createFolder(p, false, { name: 'Room', members: [b.id, a.id] });
  assert.deepEqual(project.trackOrder.slice(0, 4), [folder.id, b.id, a.id, c.id]);
  assert.equal(project.tracks, p.tracks);
  assert.deepEqual(displayedTracks(project).slice(0, 3), [b, a, c]);
  const folded = editFolder(project, folder.id, { collapsed: true });
  assert.equal(folded.tracks, p.tracks);
  assert.equal(arrangementRows(folded).length, p.tracks.length - 1);
  assert.deepEqual(displayedTracks(folded), displayedTracks(project));
  assert.deepEqual(sessionPlan(folded, lib, 48000), before);
  const reordered = moveLane(project, a.id, b.id, false);
  assert.deepEqual(reordered.folders[0].members, [a.id, b.id]);
  const moved = moveLane(reordered, folder.id, bus.id, true);
  assert.deepEqual(moved.trackOrder.slice(0, 5), [c.id, bus.id, folder.id, a.id, b.id]);
  verify(moved);
  assert.equal(removeTrack(moved, a.id).folders[0].members.length, 1);
  const empty = assignFolder(removeTrack(moved, a.id), b.id);
  verify(empty);
  assert.deepEqual(empty.folders[0].members, []);
  const more = addTrack(empty, newTrack('audio', 3));
  verify(more);
  const next = ungroup(more, folder.id);
  assert.equal(next.folders, undefined);
  verify(next);
});
test('a summing folder restores previous destinations and preserves sends when tracks leave', async () => {
  const { p, a, b, c, bus } = session();
  const { project: q, folder: f } = createFolder(p, true, { name: 'Ensemble', members: [a.id, b.id] });
  const titled = changeTrack(q, f.bus, { name: 'Strings', color: '#ffeebb' });
  assert.equal(titled.folders[0].name, 'Strings');
  assert.equal(titled.folders[0].color, '#ffeebb');
  const updated = editFolder(titled, f.id, { name: 'Brass', members: [b.id, a.id] });
  assert.equal(updated.tracks.find((t) => t.id === f.bus).name, 'Brass');
  assert.ok(validGroups(updated));
  const t = (p: Project, id: string) => p.tracks.find((t) => t.id === id);
  assert.equal(t(q, f.bus).output, bus.id);
  assert.equal(t(q, a.id).output, f.bus);
  assert.deepEqual(t(q, a.id).sends, a.sends);
  assert.equal(t(q, c.id).output, MASTER);
  const added = assignFolder(q, c.id, f.id);
  assert.equal(t(added, c.id).output, f.bus);
  const left = assignFolder(added, a.id);
  assert.equal(t(left, a.id).output, bus.id);
  assert.equal(t(left, b.id).output, f.bus);
  verify(left);
  verify(mixerTemplate(left));
  const signal = new AbortController().signal;
  const file = await archive(left, new Map(), 'Groups', signal, () => {});
  const loaded = (await readArchive(file, signal, () => {})).project;
  assert.deepEqual(loaded.folders, left.folders);
  const clean = ungroup(loaded, f.id, true);
  assert.equal(clean.tracks.length, p.tracks.length);
  assert.equal(t(clean, b.id).output, bus.id);
  assert.equal(t(clean, c.id).output, MASTER);
  verify(clean);
  const ordinary = ungroup(q, f.id);
  assert.equal(t(ordinary, b.id).output, f.bus);
  assert.equal(t(ordinary, f.bus).name, 'Ensemble');
  verify(ordinary);
  const missing = removeTrack(q, bus.id);
  verify(missing);
  assert.equal(t(ungroup(missing, f.id, true), a.id).output, MASTER);
});
test('folder operations reject feedback and conflicting ownership before publication', () => {
  const { p, a, b, bus, aux } = session();
  const { project: q, folder: f } = createFolder(p, true, { members: [a.id, b.id] });
  assert.throws(() => editFolder(q, f.id, { members: [bus.id, a.id] }), /feedback/);
  assert.throws(() => createFolder(q, false, { members: [a.id] }), /outside/);
  assert.throws(() => createFolder(q, false, { members: [MASTER] }));
  assert.throws(() => createFolder(q, true, { members: [aux.id, aux.id] }));
  const conflict = changeTrack(q, aux.id, { sends: [{ to: f.bus, gain: 0, pre: true }] });
  assert.throws(() => assignFolder(conflict, aux.id, f.id), /already sends/);
  const bad = { ...q, folders: [{ ...f, members: [b.id, a.id] }] };
  assert.equal(validGroups(bad), false);
  assert.throws(() => verify(bad));
  verify(q);
});
