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

test('a mixer template keeps the live routing and assignments without printing audio or the old timeline', async () => {
  const { project, library, source, group } = example();
  source.input = '1';
  source.solo = true;
  source.mix.curves.gain = [{ time: 2, value: 2 }];
  group.mix.fx.mid = -4;
  group.edited = newTrack('bus', 1).mix;
  project.loop = true;
  project.bpm = 142;
  project.range = { start: 1, end: 2 };
  project.markers = [{ name: 'Private marker', time: 1.5, id: crypto.randomUUID() }];
  const blob = await archive(project, library, 'Studio', signal, ignore, true);
  const bytes = await blob.arrayBuffer();
  assert.equal(bytes.byteLength, 12 + new DataView(bytes).getUint32(8, true));
  assert.doesNotMatch(new TextDecoder().decode(bytes), /Strings\.wav|Private marker/);
  const { project: saved, imports } = await readArchive(blob, signal, ignore);
  assert.deepEqual(imports, []);
  assert.deepEqual(saved.clips, []);
  assert.equal(saved.loop, false);
  assert.equal(saved.range, null);
  assert.equal(saved.bpm, 142);
  const [voice, bus] = saved.tracks;
  assert.equal(voice.armed, true);
  assert.equal(voice.input, '1');
  assert.equal(voice.source, undefined);
  assert.equal(voice.solo, false);
  assert.deepEqual(voice.mix.curves.gain, []);
  assert.deepEqual(voice.sends, source.sends);
  assert.equal(voice.output, bus.id);
  assert.equal(bus.mix.fx.mid, -4);
  assert.equal(bus.edited, undefined);
  assert.equal(source.mix.curves.gain.length, 1);
  assert.equal(source.solo, true);
  assert.equal(library.size, 1);
});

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

test('a stalled UI or interrupted input retains complete pages and the committed partial quantum', async () => {
  const { ConsoleProcessor } = await import('./processor');
  const { buildPlan } = await import('./graph');
  const { processTakes } = await import('./takes');
  const { processAudioToSpectrogram } = await import('../audioEngine');
  const capture = new Recorder({ ...record, backing: false }, info, devices(), true);
  const pool = capture.reserve();
  assert.ok(pool.length * PAGE_SIZE >= 8 * info.rate);
  const processor = new ConsoleProcessor(info.rate, () => {
    /* no messages serviced during capture */
  });
  processor.command({ type: 'load', plan: buildPlan(newProject(), new Map(), info.rate), bank: new Map() });
  processor.command(structuredClone({ type: 'take', take: capture.take, pool }));
  const length = 13 * PAGE_SIZE + 113;
  const l = Float32Array.from({ length }, (_, i) => Math.sin(i * 0.123) * 1.3);
  const r = Float32Array.from({ length }, (_, i) => Math.cos(i * 0.1345) * 0.5);
  for (let start = 0; start < length; start += 128) {
    const n = Math.min(128, length - start);
    processor.process(
      [l.subarray(start, start + n), r.subarray(start, start + n)],
      [new Float32Array(n), new Float32Array(n)],
    );
  }
  // No final 'finish' or page delivery. Simulate the processor going away.
  const takes = capture.result();
  assert.deepEqual(takes[1].audio.read(0), l);
  assert.deepEqual(takes[1].audio.read(1), r);
  const staged = await takes[1].growing.completed(takes[1].audio);
  assert.ok(staged.frames > 0 && staged.frames <= takes[1].audio.length / 512);
  const imports = await processTakes(takes, ignore);
  const independent = await processAudioToSpectrogram(PcmAudio.fromChannels([l, r], info.rate));
  assert.deepEqual(imports[1].audio.spectrogram, independent.spectrogram);
});

test('short punch reserves only required pages and a missing input quantum is disclosed', async () => {
  const { ConsoleProcessor } = await import('./processor');
  const { buildPlan } = await import('./graph');
  for (const shared of [false, true]) {
    const capture = new Recorder({ ...record, backing: false, length: 384 / info.rate }, info, devices(), shared);
    const pool = capture.reserve();
    assert.equal(pool.length, 1);
    let warning = '';
    const processor = new ConsoleProcessor(info.rate, (e) => {
      if (e.type === 'page') capture.write(e.page, e.length);
      if (e.type === 'finished') warning = e.warning;
    });
    processor.command({ type: 'load', plan: buildPlan(newProject(), new Map(), info.rate), bank: new Map() });
    processor.command({ type: 'take', take: capture.take, pool });
    for (const v of [1, 0, 2])
      processor.process(v ? [new Float32Array(128).fill(v), new Float32Array(128)] : [], [
        new Float32Array(128),
        new Float32Array(128),
      ]);
    const take = capture.result()[0];
    assert.equal(take.audio.length, 384);
    assert.deepEqual(take.audio.read(0, 127, 130), Float32Array.of(1, ...new Float32Array(128), 2));
    assert.match(warning, /128 missing frames/);
  }
});

test('two arms on the same input share analysis and keep independent source and undo identities', async () => {
  const { processTakes } = await import('./takes');
  const capture = new Recorder(
    { ...record, targets: [record.targets[0], { lane: 'clean', name: 'Clean', map: '0' }] },
    info,
    devices(),
    false,
  );
  const page = capture.page();
  page[0].fill(0.2);
  capture.write(page, PAGE_SIZE);
  const [a, b] = await processTakes(capture.result(), ignore);
  assert.equal(a.audio.spectrogram, b.audio.spectrogram);
  assert.notEqual(a.audio.audioBuffer, b.audio.audioBuffer);
  assert.notEqual(a.audio.operation.id, b.audio.operation.id);
  assert.equal(a.audio.sourceFileName, 'Voice.wav');
  assert.equal(b.audio.sourceFileName, 'Clean.wav');
});
