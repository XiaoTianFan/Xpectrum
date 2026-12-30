import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { demo, demoSource } from './demo';
import { hasScore, originals, score, scoreId } from './demoScore';
import { validateSessionHeader } from './project';
import { PcmAudio } from '../dsp/pcm';
import { buildPlan } from './graph';
import { newProject, type Library, type Project } from './model';

const asset = (url: string) => readFile(new URL('../../../public' + url, import.meta.url));

test('the advertised demo is a playable native score with embedded PCM and stable guide destinations', async () => {
  const bytes = await asset(demo.url);
  assert.equal(bytes.byteLength, demo.bytes);
  assert.equal(bytes.toString('ascii', 0, 8), 'XPECTR01');
  let position = 12 + bytes.readUInt32LE(8);
  const header = validateSessionHeader(JSON.parse(bytes.toString('utf8', 12, position)));
  const project = header.project as Project;
  const library: Library = new Map();
  assert.equal(header.title, demo.title);
  assert.equal(hasScore(newProject()), false);
  assert.ok(hasScore(project));
  assert.equal(header.documents.length, 8);
  const read = (info: { channels: number; frames: number }) =>
    Array.from({ length: info.channels }, () => {
      const start = position;
      position += info.frames * 4;
      const plane = new Float32Array(Uint8Array.from(bytes.subarray(start, position)).buffer);
      assert.equal(plane.length, info.frames);
      assert.ok(plane.every(Number.isFinite));
      assert.ok(plane.some((sample) => Math.abs(sample) > 0.01));
      return plane;
    });
  for (const doc of header.documents) {
    const buffer = PcmAudio.fromChannels(read(doc), doc.rate);
    library.set(doc.id, { id: doc.id, name: doc.name, version: doc.version, buffer, color: '#000' });
  }
  const samples = new Map<string, Float32Array[]>();
  for (const track of project.tracks) {
    assert.ok(!track.armed && !track.mute && !track.solo);
    const source = track.instrument?.sample;
    if (!source) continue;
    if (!samples.has(source.id)) samples.set(source.id, read(source));
    source.planes = samples.get(source.id);
  }
  assert.equal(samples.size, 4);
  assert.equal(position, bytes.length);
  assert.equal(project.tracks.filter((t) => t.kind === 'audio' || t.kind === 'instrument').length, demo.tracks);
  assert.equal(project.clips.length, 247);
  assert.equal(project.clips.filter((c) => c.warp).length, 38);
  assert.equal(project.markers.length, 8);
  assert.deepEqual(
    project.markers.map((m) => m.time),
    [0, 40, 112, 168, 224, 288, 336, 392],
  );
  assert.equal(project.folders.length, 4);
  assert.equal(project.folders.filter((f) => f.bus).length, 2);
  for (const f of project.folders.filter((f) => f.bus)) {
    assert.ok(f.members.length > 2);
    for (const id of f.members) assert.equal(project.tracks.find((t) => t.id === id).output, f.bus);
  }
  const paper = project.tracks.find((t) => t.followTempo);
  assert.deepEqual(paper.followTempo, { mode: 'rhythm', bpm: 132 });
  const cuts = project.clips.filter((c) => c.track === paper.id);
  assert.ok(cuts.every((c) => c.tempoBase && c.warp.preserve));
  assert.ok(cuts.some((c) => c.warp.pins.length > 2));
  assert.equal(project.tempoHidden ?? false, false);
  assert.equal(Math.max(...project.tempo.map((t) => t.bpm)), 184);
  assert.equal(Math.min(...project.tempo.map((t) => t.bpm)), 36);
  assert.equal(score.length, project.markers.length);
  for (const [i, cue] of score.entries()) {
    assert.equal(project.markers[i].id, scoreId(i + 1));
    const track = project.tracks.find((t) => t.id === scoreId(cue.track));
    assert.ok(track);
    if (cue.view === 'stretch')
      assert.ok(project.clips.find((c) => c.id === scoreId(cue.clip) && c.track === track.id)?.warp);
    else if (cue.view === 'sequence' || cue.view === 'melody') assert.ok(track.midiDevices[cue.view].enabled);
    else if (cue.view === 'tempo') assert.equal(track.id, paper.id);
    else if (cue.view === 'automation') assert.ok(track.mix.curves[cue.lane].length > 1);
    else {
      assert.ok(track.instrument?.sampler);
      if (cue.view === 'piano') {
        for (const id of cue.notes) assert.ok(track.instrument.notes.some((note) => note.id === scoreId(id)));
      }
    }
  }
  for (const rate of [44100, 48000]) {
    const plan = buildPlan(project, library, rate);
    assert.equal(plan.channels.length, 23);
    assert.equal(plan.frames / rate, demo.duration);
    assert.ok(demo.duration >= 360);
    assert.equal(
      plan.channels.reduce((n, c) => n + (c.instrument?.notes.length ?? 0), 0),
      1948,
    );
  }
  for (const original of originals) assert.ok((await asset('/demo/' + original.name)).length > 0);
});

function source(signal = new AbortController().signal) {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(Uint8Array.of(1, 2, 3));
      controller.enqueue(Uint8Array.of(4));
      controller.enqueue(Uint8Array.of(5, 6, 7));
      controller.close();
    },
  });
  return demoSource(stream.getReader(), signal, () => {});
}

test('demo streaming handles split samples, premature ends, oversized reads and cancellation', async () => {
  const incoming = source();
  assert.deepEqual([...new Uint8Array(await incoming.take(2))], [1, 2]);
  assert.deepEqual([...new Uint8Array(await incoming.take(4))], [3, 4, 5, 6]);
  await assert.rejects(incoming.take(2), /download/);
  await assert.rejects(source().take(demo.bytes + 1), /download/);
  await assert.rejects(source(AbortSignal.abort()).take(4), { name: 'AbortError' });
});
