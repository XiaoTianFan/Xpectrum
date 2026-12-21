import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PcmAudio, PAGE_SIZE } from '../dsp/pcm';
import { archive, readArchive } from './project';
import { newTrack, newClip, newProject, type Library } from './model';
import { Recorder, type RecordOptions } from './takes';
import { devices } from './devices';

const signal = new AbortController().signal;
const ignore = () => {};

function example() {
  const project = newProject();
  const source = newTrack('audio', 1, 'Strings', undefined, 3);
  const group = newTrack('bus', 1);
  const aux = newTrack('aux', 1);
  source.output = group.id;
  source.sends = [{ to: aux.id, pre: true, gain: -7.5 }];
  source.armed = true;
  project.tracks.unshift(source, group, aux);
  project.clips.push(newClip(source.id, 3, 1));
  const planes = [new Float32Array(PAGE_SIZE + 1).fill(1.15), new Float32Array(PAGE_SIZE + 1).fill(-0.31)];
  const buffer = PcmAudio.fromChannels(planes, 44100);
  const library: Library = new Map([[3, { id: 3, name: 'Strings.wav', version: 'v1', color: source.color, buffer }]]);
  return { project, library, planes, source, group, aux };
}

test('session preserves raw float planes and routing with no history or device details', async () => {
  const { project, library, planes, source } = example();
  const bytes = await (await archive(project, library, 'Prélude', signal, ignore)).arrayBuffer();
  const length = 12 + new DataView(bytes).getUint32(8, true);
  const text = new TextDecoder().decode(bytes.slice(12, length));
  const header = JSON.parse(text);
  assert.equal(header.title, 'Prélude');
  assert.equal(header.project.tracks[0].id, source.id);
  assert.deepEqual(header.project.tracks[0].sends, source.sends);
  assert.equal(header.project.clips[0].source, 3);
  assert.doesNotMatch(text, /deviceId|sinkId|monitorLevel|audioHistory/);
  for (let c = 0; c < 2; c++)
    assert.deepEqual(
      new Float32Array(bytes.slice(length + c * planes[c].byteLength, length + (c + 1) * planes[c].byteLength)),
      planes[c],
    );
  await assert.rejects(readArchive(new Blob([bytes.slice(0, -1)]), signal, ignore), /incomplete/);
  new DataView(bytes).setFloat32(length, NaN, true);
  await assert.rejects(readArchive(new Blob([bytes]), signal, ignore), /Non-finite/);
});

test('invalid references, feedback and cancelled reads cannot replace the session', async () => {
  const { project, library, group, aux } = example();
  const write = () => archive(project, library, 'Session', signal, ignore);
  const file = await write();
  group.output = aux.id;
  aux.output = group.id;
  await assert.rejects(write(), /feedback/);
  project.clips[0].source = 99;
  await assert.rejects(write(), /references/);
  await assert.rejects(readArchive(file, AbortSignal.abort(), ignore), { name: 'AbortError' });
  await assert.rejects(readArchive(new Blob(['not an audio session']), signal, ignore), /Choose an Xpectrum/);
});

const record: RecordOptions = {
  targets: [
    { lane: 'voice', name: 'Voice', map: '0' },
    { lane: 'room', name: 'Room', map: '0,1' },
  ],
  monitorMap: '0,1',
  monitorLevel: 0,
  through: false,
  backing: true,
  timed: false,
  origin: 1,
  length: 0,
  bars: 0,
  bpm: 120,
  beats: 4,
  replace: false,
  crossfade: 0.004,
};
const info = { rate: 48000, maxOutput: 2, inputs: 2, output: 0.02 };
test('first take keeps frame zero, overlapping armed maps share immutable pages, backing enables correction', () => {
  const recorder = new Recorder(record, info, devices());
  assert.equal(recorder.take.correction, 0);
  assert.deepEqual(recorder.take.inputs, [0, 1]);
  const page = recorder.page();
  page[0][0] = 0.25;
  page[1][0] = -0.125;
  recorder.write(page, 93);
  const [v, r] = recorder.result();
  assert.equal(v.audio.length, 93);
  assert.equal(v.audio.numberOfChannels, 1);
  assert.equal(v.audio.planes[0][0], r.audio.planes[0][0]);
  assert.equal(r.audio.read(0, 0, 1)[0], 0.25);
  assert.equal(r.audio.read(1, 0, 1)[0], -0.125);
  const timed = new Recorder({ ...record, timed: true, through: true, bars: 1 }, info, devices());
  assert.equal(timed.take.correction, 960);
  assert.equal(timed.take.lead, 96000);
  assert.deepEqual(timed.take.through, [
    { track: 'voice', left: 0, right: 0 },
    { track: 'room', left: 0, right: 1 },
  ]);
});
test('negative manual correction cannot synthesize missing pre-roll or extend the punch', () => {
  const recorder = new Recorder({ ...record, length: 0.1 }, info, { ...devices(), offsetMs: -30 });
  assert.equal(recorder.take.length, 3360);
  recorder.write(recorder.page(), 3360);
  const take = recorder.result()[0];
  assert.equal(take.time, 1.03);
  assert.equal(take.time + take.audio.duration, 1.1);
  assert.throws(() => new Recorder({ ...record, length: 0.01 }, info, { ...devices(), offsetMs: -30 }), /exceeds/);
});
