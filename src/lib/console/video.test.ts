import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PcmAudio } from '../dsp/pcm';
import type { VideoSource } from '../importAudio';
import { buildPlan, planChanges, sessionPlan } from './graph';
import { ConsoleProcessor, type Event } from './processor';
import { maxTime, newClip, newProject, newTrack, type Library } from './model';
import { displayedLanes, displayedTracks, moveLane, resizeLane } from './trackLayout';
import { archive, mixerTemplate } from './project';
import { addVideo, adjustVideo, enableVideo, removeVideo, videoCursor } from './video';
import { openLinkedVideo, videoLanesSchema } from './videoArchive';

const file = new File(['private movie bytes'], 'Rehearsal.mp4');
const source: VideoSource = { file, offset: 0.125, audioStart: 0.2, videoEnd: 5 };
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-8, a + ' != ' + b);

test('all video rows share an exclusive enable switch, independent of audio clips', () => {
  const project = newProject();
  const first = addVideo(project, 1, source, 4, 0);
  const both = addVideo(first, 4, source, 4, 3);
  const enabled = enableVideo(both, 4);
  assert.deepEqual(
    both.videos.map((lane) => lane.enabled),
    [true, false],
  );
  assert.deepEqual(
    enabled.videos.map((lane) => lane.enabled),
    [false, true],
  );
  assert.equal(enabled.clips, project.clips);
  assert.equal(enabled.tracks, project.tracks);
  assert.equal(enableVideo(enabled, 4), enabled);
  assert.equal(enableVideo(enabled, 90), enabled);
  assert.ok(!enableVideo(enabled).videos.some((lane) => lane.enabled));
  assert.deepEqual(removeVideo(enabled, 1).videos, [enabled.videos[1]]);
  assert.equal(removeVideo(first, 1).videos, undefined);
  assert.equal(addVideo(enabled, 1, source, 4, 9), enabled);
});

test('container priming, lane placement and in/out trims share the audio sample clock', () => {
  const atZero = addVideo(newProject(), 1, source, 4, 0).videos[0];
  assert.equal(atZero.start, 0);
  assert.equal(atZero.offset, 0.125);
  assert.deepEqual(videoCursor(atZero, 0), { inside: true, time: 0 });
  const lane = addVideo(newProject(), 1, source, 4, 2).videos[0];
  assert.equal(lane.start, 1.875);
  assert.equal(videoCursor(lane, 1).inside, false);
  assert.equal(videoCursor(lane, 2).time, 0);
  const a = adjustVideo(lane, 'left', 2.5);
  const b = adjustVideo(a, 'right', 3);
  assert.equal(b.length, 0.5);
  assert.equal(videoCursor(b, 2.5).time, 0.5);
  assert.equal(videoCursor(b, 3).inside, false);
  near(videoCursor(b, 8).time, 0.999);
  const c = adjustVideo(b, 'move', 7);
  near(videoCursor(c, 7.25).time, 0.75);
  near(videoCursor(c, 7).time, 0.5);
  assert.equal(adjustVideo(c, 'right', 100).length, source.videoEnd - c.offset);
  assert.equal(adjustVideo(c, 'left', 0).offset, 0);
  assert.equal(adjustVideo(c, 'move', 1e7).start, maxTime - c.length);
  assert.equal(adjustVideo(c, 'move', -1).start, 0);
});

test('AVI picture length comes from the JPEG index and a short soundtrack is safe', () => {
  const jpeg = { frames: [10, 20, 24, 30, 31, 80], rate: 25 };
  const lane = addVideo(newProject(), 1, { file, offset: 0, audioStart: 0, jpeg }, 6, 1).videos[0];
  near(lane.length, 3 / 25);
  assert.equal(videoCursor(lane, 1.08).inside, true);
  assert.equal(videoCursor(lane, 1.2).inside, false);
});

function fixture() {
  const buffer = PcmAudio.fromChannels([new Float32Array(16000)], 16000);
  const library: Library = new Map([
    [4, { id: 4, name: 'Rehearsal', video: source, color: '#0000ff', version: 'v1', buffer }],
  ]);
  const project = addVideo(newProject(), 4, source, 1, 0);
  const track = newTrack('audio', 1, 'Original', '#0000ff', 4);
  project.tracks.unshift(track);
  project.clips.push(newClip(track.id, 4));
  return { project, library };
}

test('picture placement can cross an audio header without changing the playback graph or strip numbering', () => {
  const { project, library } = fixture();
  const plan = sessionPlan(project, library, 48000);
  const t = project.tracks[0];
  const sorted = resizeLane(moveLane(project, 4, t.id, true), 4, 1.5);
  assert.deepEqual(displayedLanes(sorted), [t, sorted.videos[0], project.tracks[1]]);
  assert.equal(sorted.videos[0].heightScale, 1.5);
  assert.equal(sessionPlan(sorted, library, 48000), plan);
  assert.deepEqual(displayedTracks(sorted), project.tracks);
  const extra = addVideo(sorted, 9, source, 1, 0);
  assert.deepEqual(extra.trackOrder, [t.id, 4, 9, 'master']);
  assert.deepEqual(removeVideo(extra, 4).trackOrder, [t.id, 9, 'master']);
  assert.deepEqual(mixerTemplate(extra).trackOrder, [t.id, 'master']);
});

test('only the listening plan includes the enabled picture tail, including a loop crossing audio end', () => {
  const { project, library } = fixture();
  const rate = 48000;
  const movie = sessionPlan(project, library, rate);
  assert.equal(movie.frames, rate * 4.875);
  assert.equal(sessionPlan(enableVideo(project), library, rate).frames, rate);
  assert.equal(buildPlan(project, library, rate).frames, rate);
  const loop = sessionPlan({ ...project, loop: true, range: { start: 1.125, end: 3 } }, library, rate);
  assert.equal(loop.loop, true);
  assert.equal(loop.start, rate * 1.125);
  assert.equal(loop.end, rate * 3);
  const offline: Library = new Map([[4, { ...library.get(4), video: undefined }]]);
  assert.equal(sessionPlan(project, offline, rate).frames, rate);
});

test('picture gestures only revise transport limits when the active video tail changes', () => {
  const { project, library } = fixture();
  const rate = 48000;
  const original = sessionPlan(project, library, rate);
  const head = { ...project, videos: [adjustVideo(project.videos[0], 'left', 1)] };
  assert.equal(sessionPlan(head, library, rate), original);
  const tail = { ...head, videos: [adjustVideo(head.videos[0], 'right', 2)] };
  const cut = sessionPlan(tail, library, rate);
  assert.equal(cut.channels, original.channels);
  assert.equal(cut.frames, 2 * rate);
  assert.equal(cut.end, 2 * rate);
  const disabled = sessionPlan(enableVideo(tail), library, rate);
  assert.equal(disabled.frames, rate);
  assert.equal(disabled.channels, original.channels);
  const changed = sessionPlan({ ...project, bpm: 111 }, library, rate);
  assert.equal(changed.bpm, 111);
  assert.equal(changed.frames, original.frames);
});

test('hiding a picture during its silent tail reports the new end without leaving a phantom duration', () => {
  const { project, library } = fixture();
  const rate = 16000;
  const movie = sessionPlan(project, library, rate);
  const audio = sessionPlan(enableVideo(project), library, rate);
  const events: Event[] = [];
  const processor = new ConsoleProcessor(rate, (e) => events.push(e));
  processor.command({ type: 'load', plan: movie, bank: new Map([[4, [new Float32Array(rate)]]]) });
  processor.command({ type: 'play', frame: 3 * rate, serial: 2 });
  processor.process([], [new Float32Array(128), new Float32Array(128)]);
  const revision = planChanges(audio, movie);
  assert.deepEqual(revision.channels, []);
  processor.command({ type: 'mix', plan: revision });
  processor.process([], [new Float32Array(128), new Float32Array(128)]);
  assert.deepEqual(
    events.find((e) => e.type === 'end'),
    { type: 'end', position: rate, serial: 2 },
  );
  processor.command({ type: 'pause', serial: 3 });
  const paused = events.find((e) => e.type === 'clock' && e.serial === 3);
  assert.ok(paused?.type === 'clock');
  assert.equal(paused.position, rate);
});

test('session carries picture timing and a relink check without embedding source bytes', async () => {
  const { project, library } = fixture();
  const save = () => archive(project, library, 'Picture', new AbortController().signal, () => {});
  const data = await (await save()).arrayBuffer();
  const end = 12 + new DataView(data).getUint32(8, true);
  const text = new TextDecoder().decode(data.slice(12, end));
  assert.doesNotMatch(text, /private movie bytes|Rehearsal\.mp4/);
  assert.equal(data.byteLength, end + 16000 * 4);
  const [saved] = videoLanesSchema.parse(JSON.parse(text).project.videos);
  assert.equal(saved.start, project.videos[0].start);
  assert.equal(saved.offset, project.videos[0].offset);
  assert.equal(saved.bytes, file.size);
  assert.equal(saved.signature.length, 64);
  assert.equal(project.videos[0].signature, undefined);
  assert.equal(mixerTemplate(project).videos, undefined);
  await assert.rejects(openLinkedVideo(saved, new File([new Uint8Array(file.size)], file.name)), /does not match/);
  await assert.rejects(openLinkedVideo(saved, new File([], file.name)), /does not match/);
  project.videos[0].source = 42;
  await assert.rejects(save(), /references/);
});

test('invalid movie ranges, duplicate sources and multiple enabled pictures fail validation', () => {
  const lane = addVideo(newProject(), 1, source, 3, 0).videos[0];
  assert.ok(videoLanesSchema.safeParse([lane]).success);
  for (const lanes of [
    [lane, { ...lane, enabled: false }],
    [lane, { ...lane, source: 2 }],
    [{ ...lane, start: maxTime }],
    [{ ...lane, offset: -0.01 }],
    [{ ...lane, length: 0 }],
    [{ ...lane, offset: 1, duration: 0.5 }],
  ])
    assert.equal(videoLanesSchema.safeParse(lanes).success, false);
});
