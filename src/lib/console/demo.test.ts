import { test } from 'node:test';
import assert from 'node:assert/strict';
import { open, readFile } from 'node:fs/promises';
import { cues, envelope } from '../../../public/demo/album.js';
import { demo, demoSource } from './demo';
import {
  demoEntrance,
  entranceTime,
  hasScore,
  originals,
  score,
  scoreId,
  studies,
  studyTime,
  studyId,
} from './demoScore';
import { validateSessionHeader } from './project';
import { PcmAudio } from '../dsp/pcm';
import { beatAt } from './tempo';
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
  assert.equal(header.documents.length, 13);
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
  assert.equal(samples.size, 7);
  assert.equal(position, bytes.length);
  assert.equal(project.tracks.filter((t) => t.kind === 'audio' || t.kind === 'instrument').length, demo.tracks);
  assert.equal(project.clips.length, 438);
  assert.equal(project.clips.filter((c) => c.warp).length, 122);
  assert.equal(project.markers.length, 8);
  assert.deepEqual(
    project.markers.map((m) => m.time),
    [0, 92, 260, 356, 460, 628, 724, 844],
  );
  assert.equal(project.folders.length, 5);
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
  assert.equal(studies.length, score.length);
  assert.equal(cues.length, score.length);
  for (const hash of ['', '#', '#demo/0', '#demo/9', '#demo/3/extra', '#demolition', '#demo/1.5', '#demo/01'])
    assert.equal(demoEntrance(hash), undefined);
  assert.equal(entranceTime(project, demoEntrance('#demo')), 0);
  assert.equal(project.tempo.length, 56);
  for (const [i, study] of studies.entries()) {
    assert.equal(entranceTime(project, demoEntrance('#demo/' + (i + 1))), project.markers[i].time);
    assert.equal(entranceTime(project, demoEntrance('#demo/' + (i + 1) + '/variation')), studyTime(project, i) - 0.23);
    const bar = beatAt(project.tempo, project.markers[i].time) / project.beats;
    assert.ok(Math.abs(Math.round(bar) - bar) < 1e-5);
    const time = studyTime(project, i);
    assert.equal(cues[i].name, project.markers[i].name);
    assert.equal(cues[i].start, Math.round(project.markers[i].time));
    assert.equal(cues[i].variation, study.title);
    assert.ok(Math.abs(cues[i].at - time) < 0.001);
    assert.ok(time > project.markers[i].time && time < (project.markers[i + 1]?.time ?? demo.duration));
    const channel = project.tracks.find((t) => t.id === scoreId(study.track));
    if (study.view === 'resonator') {
      assert.equal(channel.kind, 'aux');
      assert.equal(channel.mix.fx.resonance, 100);
      assert.ok(project.tracks.filter((t) => t.sends.some((s) => s.to === channel.id)).length >= 12);
    } else if (study.view === 'automation') assert.ok(channel.mix.curves[study.lane].length >= 5);
    else if (study.view === 'stretch') {
      const cut = project.clips.find((c) => c.track === channel.id && c.id === scoreId(study.clip));
      assert.ok(cut.warp.percent > 650 && !cut.warp.preserve);
    } else assert.ok(channel.instrument.sample);
  }
  const anchor = project.clips.find((c) => c.id === studyId(0));
  assert.equal(studyTime({ ...project, clips: [{ ...anchor, start: 108 }] }, 0), 108);
  assert.equal(studyTime({ ...project, clips: [] }, 0), undefined);
  assert.equal(studyTime(newProject(), 1), undefined);
  for (const rate of [44100, 48000]) {
    const plan = buildPlan(project, library, rate);
    assert.equal(plan.channels.length, 32);
    assert.equal(plan.frames / rate, demo.duration);
    assert.ok(demo.duration >= 900);
    assert.equal(
      plan.channels.reduce((n, c) => n + (c.instrument?.notes.length ?? 0), 0),
      3303,
    );
  }
  for (const original of originals) assert.ok((await asset('/demo/' + original.name)).length > 0);
});

test('the reference mix has a gapless chapter for every entry in the playable score', async () => {
  // Reading the ID3v2.3 chapter table is sufficient. Avoid decoding a
  // sixteen-minute file or requiring ffprobe to run the unit suite.
  const file = await open(new URL('../../../public' + demo.originalMix, import.meta.url));
  const prefix = Buffer.alloc(10);
  let tag: Buffer;
  try {
    await file.read(prefix, 0, prefix.length, 0);
    const size = prefix.subarray(6).reduce((a, b) => 128 * a + b, 0);
    assert.ok(size < (await file.stat()).size);
    tag = Buffer.alloc(10 + size);
    await file.read(tag, 0, tag.length, 0);
    // 48 kHz MPEG-1 Layer III, 224 kb/s CBR. Each 24 ms frame has
    // exactly 672 bytes. Avoid time drift when browsers seek by byte.
    const frames = (await file.stat()).size - tag.length;
    const stride = 672;
    assert.equal(frames % stride, 0);
    assert.ok(Math.abs((frames / stride) * 0.024 - demo.duration) < 0.1);
    for (let i = 0; i < 8; i++) {
      await file.read(prefix, 0, 4, tag.length + stride * Math.floor((i * frames) / stride / 8));
      assert.equal(prefix[0], 255);
      assert.equal(prefix[2] >> 2, 49);
    }
  } finally {
    await file.close();
  }
  assert.equal(tag.toString('ascii', 0, 3), 'ID3');
  assert.equal(tag[3], 3);
  assert.ok(tag.includes(await asset('/demo/Sleeve.jpg')));
  const chapters: [number, number][] = [];
  for (let at = 10; at + 10 < tag.length && tag[at]; at += 10 + tag.readUInt32BE(at + 4)) {
    if (tag.toString('ascii', at, at + 4) !== 'CHAP') continue;
    const start = tag.indexOf(0, at + 10) + 1;
    chapters.push([tag.readUInt32BE(start), tag.readUInt32BE(start + 4)]);
  }
  const ends = [0, 92, 260, 356, 460, 628, 724, 844, demo.duration];
  assert.deepEqual(
    chapters,
    score.map((_, i) => [ends[i] * 1000, ends[i + 1] * 1000]),
  );
});

test('the listening score links to the current mix and all sixteen playable entrances', async () => {
  const player = (await asset(demo.player + 'index.html')).toString('utf8');
  assert.ok(player.includes('src="' + demo.originalMix + '"'));
  assert.equal(envelope.length, demo.duration * 2);
  assert.equal(Math.max(...envelope), 100);
  for (let i = 0; i < envelope.length; i += 2) {
    assert.ok(envelope[i] >= envelope[i + 1] && envelope[i + 1] >= 0);
  }
  const guide = (await asset('/demo/Listening-score.pdf')).toString('latin1');
  const site = 'https://xpectrum.xiaotianfanx.com';
  assert.ok(guide.startsWith('%PDF'));
  assert.ok(guide.includes(site + demo.player + ')'));
  for (let i = 1; i <= score.length; i++) {
    for (const suffix of ['', '/variation']) assert.ok(guide.includes(site + '/studio/#demo/' + i + suffix + ')'));
  }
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
