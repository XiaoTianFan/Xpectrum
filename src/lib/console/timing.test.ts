import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PcmAudio } from '../dsp/pcm';
import { mapTime } from '../processors/warp';
import {
  addPin,
  movePin,
  editForClip,
  applyClipWarp,
  newWarp,
  durationOf,
  mapping,
  applyMidiWarp,
  midiWarp,
  setDurationPercent,
} from './timing';
import { newClip, newTrack, newProject, clipLength, editedSource, splitClip, trimClip, type Library } from './model';
import { warpAudio, cachedWarp, withWarpedMedia, warpedVoices, releaseWarps } from './warpAudio';
import { buildPlan, revisionOf, neededMedia } from './graph';
import { buildBank } from './bank';
import { Mixer } from './render';
import { matchInputs, matchPlan, matchedProject, auditionProject, clipAudio, type MatchResult } from './clipMatch';

const rate = 16000;
const signal = new AbortController().signal;
const near = (a: number, b: number, e = 1e-7) => assert.ok(Math.abs(a - b) < e, a + ' vs ' + b);
function example() {
  const project = newProject();
  const t = newTrack('audio', 1);
  const clip = newClip(t.id, 0);
  project.tracks.unshift(t);
  project.clips.push(clip);
  const pcm = Float32Array.from({ length: 4 * rate }, (_, i) => 0.55 * Math.sin((i * 2 * Math.PI * 440) / rate));
  const audio = PcmAudio.fromChannels([pcm], rate);
  const lib: Library = new Map([[0, { id: 0, name: 'test', color: t.color, version: 'original', buffer: audio }]]);
  return { project, t, clip, pcm, audio, lib };
}
function frequency(x: Float32Array) {
  let crossings = 0;
  for (let i = 1; i < x.length; i++) if (x[i - 1] < 0 && x[i] >= 0) crossings++;
  return (crossings * rate) / x.length;
}

test('pin edits preserve adjacent anchors, bound each interval and maintain two-way source time after trims', () => {
  const { lib, clip } = example();
  const prior = newWarp(0.5, 3);
  const a = addPin(prior, 0.25),
    b = addPin(a.edit, 0.75);
  const stretched = movePin(movePin(b.edit, 1, 1.125), 3, 4);
  const map = mapping(stretched, rate);
  near(map[1].y, 1.125);
  near(map[2].y, 2.25);
  near(map.at(-1).y, 4);
  near(durationOf(stretched), 4);
  const clipped = applyClipWarp(clip, stretched, lib);
  assert.equal(clipped.offset, 0);
  const visible = trimClip(trimClip(clipped, lib, 'left', 0.125), lib, 'right', 3.5);
  const local = editForClip(visible, lib);
  near(local.sourceStart, 0.5 + mapTime(map, 0.125, true));
  const localMap = mapping(local, rate);
  for (let i = 0; i < 3.375; i += 0.04)
    near(local.sourceStart + mapTime(localMap, i, true), 0.5 + mapTime(map, 0.125 + i, true), 0.00025);
  const reset = applyClipWarp(visible, local, lib, true);
  assert.equal(reset.warp, undefined);
  near(reset.offset, local.sourceStart);
  for (const choice of [-5, 0.1, 0.99, 300]) {
    const edited = movePin(stretched, 1, choice);
    const stretchedAgain = setDurationPercent(edited, 0);
    for (const state of [edited, stretchedAgain]) {
      for (let i = 1; i < state.pins.length; i++) {
        const a = state.pins[i - 1],
          b = state.pins[i];
        const ratio = ((b.y - a.y) * state.percent) / (b.x - a.x) / 100;
        assert.ok(ratio >= 0.12499 && ratio <= 8.00001);
      }
    }
  }
});

test('curve cuts rebase at exact endpoints; output length follows the integrated local durations', () => {
  const { clip, lib } = example();
  const edit = {
    ...newWarp(0, 4),
    mode: 'curve' as const,
    curve: [
      { x: 0, y: -0.5 },
      { x: 0.3, y: 0.4 },
      { x: 1, y: 0.65 },
    ],
  };
  const whole = applyClipWarp(clip, edit, lib);
  assert.ok(clipLength(whole, lib) > 4);
  const segment = { ...whole, offset: 0.25, length: 2.75 };
  const cut = editForClip(segment, lib);
  const full = mapping(edit, rate),
    local = mapping(cut, rate);
  near(durationOf(cut, rate), 2.75, 0.0002);
  for (let i = 0; i < 2.75; i += 0.04)
    near(cut.sourceStart + mapTime(local, i, true), mapTime(full, i + 0.25, true), 0.0002);
});

test('tape changes pitch, rhythm preserves it; playback and split mixdown use one immutable rendered source', async () => {
  const { project, clip, lib, audio, pcm } = example();
  const original = pcm.slice();
  const edit = { ...newWarp(1, 2), preserve: false, percent: 150 };
  const rendered = await warpAudio(audio, edit, signal);
  assert.equal(rendered.length, 3 * rate);
  near(frequency(rendered.read(0, rate, rate)), 440 / 1.5, 1.2);
  const rhythm = await warpAudio(audio, { ...edit, preserve: true, algorithm: 'rhythm' }, signal);
  assert.equal(rhythm.length, 3 * rate);
  near(frequency(rhythm.read(0, rate, rate)), 440, 3);
  assert.deepEqual(pcm, original);
  assert.equal(cachedWarp(audio, edit), rendered);
  project.clips = [applyClipWarp(clip, edit, lib)];
  const split = splitClip(project, lib, clip.id, 1.2);
  const plan = buildPlan(split, lib, rate);
  const jobs = warpedVoices(plan);
  assert.equal(jobs.size, 1);
  assert.equal(neededMedia(plan).size, 1);
  assert.ok([...jobs.keys()][0] < 0);
  const ready = await withWarpedMedia(jobs, lib, signal, () => {});
  const bank = await buildBank(
    plan,
    ready,
    signal,
    () => {},
    async () => undefined,
  );
  assert.equal(warpedVoices(plan, bank).size, 0);
  const mixer = new Mixer(plan, bank, 127);
  const samples = rendered.read(0);
  for (let i = 0; i < samples.length; i += 127) {
    const n = Math.min(127, samples.length - i);
    mixer.process(i, n);
    for (let j = 0; j < n; j++) assert.equal(mixer.master.left[j], samples[i + j]);
  }
  releaseWarps(new Map());
  assert.equal(cachedWarp(audio, edit), undefined);
});

test('preparing multiple warped clips reports monotone progress, preserves source identity and supports cancellation', async () => {
  const { project, clip, lib, audio } = example();
  project.clips = [80, 120, 150, 65].map((percent, i) => ({
    ...clip,
    id: crypto.randomUUID(),
    start: i * 2,
    warp: { ...newWarp(i * 0.4, 1), preserve: false, percent },
  }));
  const jobs = warpedVoices(buildPlan(project, lib, rate));
  const progress: number[] = [];
  const stopped = new AbortController();
  const first = withWarpedMedia(jobs, lib, stopped.signal, () => {});
  const second = withWarpedMedia(jobs, lib, signal, (p) => progress.push(p));
  stopped.abort();
  await assert.rejects(first, { name: 'AbortError' });
  const sources = await second;
  assert.equal(sources.get(clip.source).buffer, audio);
  assert.equal(sources.size, 5);
  assert.ok(progress.every((p, i) => p >= 0 && p <= 1 && (!i || p >= progress[i - 1])));
  assert.equal(progress.at(-1), 1);
  for (const [id, { edit }] of jobs) {
    assert.equal(sources.get(id).buffer.length, Math.round((rate * edit.percent) / 100));
    assert.equal(sources.get(id).buffer, cachedWarp(audio, edit));
  }
  releaseWarps(new Map());
});

test('a dense score reuses small edits past 48 clips and releases them with their input', async () => {
  const { project, clip, lib, audio } = example();
  project.clips = Array.from({ length: 134 }, (_, i) => ({
    ...clip,
    id: crypto.randomUUID(),
    start: i * 0.05,
    warp: { ...newWarp(i * 0.02, 0.016), preserve: false, percent: 110 + (i % 3) },
  }));
  const jobs = warpedVoices(buildPlan(project, lib, rate));
  assert.equal(jobs.size, 134);
  const ready = await withWarpedMedia(jobs, lib, signal, () => {});
  const progress: number[] = [];
  const again = await withWarpedMedia(jobs, lib, signal, (n) => progress.push(n));
  assert.deepEqual(progress, [1]);
  for (const [id, { edit }] of jobs) {
    assert.equal(again.get(id).buffer, ready.get(id).buffer);
    assert.equal(cachedWarp(audio, edit), ready.get(id).buffer);
  }
  releaseWarps(new Map());
  for (const { edit } of jobs.values()) assert.equal(cachedWarp(audio, edit), undefined);
});

test('preparing a clip accepts independent cancellation without detaching a history buffer', async () => {
  const { audio, pcm } = example();
  const a = new AbortController();
  const edit = { ...newWarp(0.13, 1), preserve: false, percent: 75 };
  const one = warpAudio(audio, edit, a.signal);
  const two = warpAudio(audio, edit, signal);
  a.abort();
  await assert.rejects(one, { name: 'AbortError' });
  const ready = await two;
  assert.equal(ready.length, 12000);
  assert.equal(pcm.length, 64000);
  await assert.rejects(warpAudio(audio, edit, a.signal), { name: 'AbortError' });
});

test('MIDI note onsets, durations and expression follow pins, and reset reverses the timing exactly', () => {
  const keys = newTrack('instrument', 1);
  const event = {
    id: crypto.randomUUID(),
    pitch: 65,
    velocity: 96,
    start: 3,
    duration: 2,
    expression: [{ at: 0.5, bend: 1, modulation: 30 }],
  };
  keys.instrument.notes = [event, { ...event, id: crypto.randomUUID(), pitch: 70, start: 4, duration: 0.25 }];
  const prior = midiWarp(keys);
  const edit = movePin(addPin(prior, 0.5).edit, 1, 1.5);
  const next = applyMidiWarp(keys, edit);
  near(next.instrument.notes[0].expression[0].at, 0.75);
  near(next.instrument.notes[1].start, 4.5);
  near(next.instrument.notes[1].duration, 0.125);
  const reset = applyMidiWarp(next, edit, true);
  assert.deepEqual(reset.instrument.notes, keys.instrument.notes);
  assert.equal(reset.warp, undefined);
  assert.notEqual(next.instrument, keys.instrument);
});

test('a stretched return replaces upstream audio once; switching live restores the routing and keeps the pins', () => {
  const { project, t, lib, audio } = example();
  const bus = newTrack('bus', 1);
  t.output = bus.id;
  project.tracks.splice(1, 0, bus);
  const output = {
    id: 1,
    name: 'print',
    color: bus.color,
    version: 'v',
    buffer: audio,
    print: { track: bus.id, base: 'v', revision: 'rev' },
  };
  lib.set(1, output);
  bus.warp = { ...newWarp(0, 4), percent: 120 };
  assert.equal(editedSource(bus, lib), output);
  const plan = buildPlan(project, lib, rate);
  assert.equal(plan.channels.find((c) => c.id === t.id).routes.length, 0);
  assert.equal(plan.frames, 4.8 * rate);
  assert.equal(plan.channels.find((c) => c.id === bus.id).voices[0].warped.document, 1);
  bus.live = true;
  const live = buildPlan(project, lib, rate);
  assert.equal(live.channels.find((c) => c.id === t.id).routes[0].target, bus.id);
  assert.equal(live.frames, 4 * rate);
  assert.notEqual(revisionOf(live, lib, bus.id), revisionOf(plan, lib, bus.id));
});

test('alignment preserves lead-in, ignored clips, prior manual warps and timeline history', async (t) => {
  // Browser production serves these exact modules as local static assets.
  t.mock.method(globalThis, 'fetch', async (url: URL) => {
    assert.equal(url.protocol, 'file:');
    assert.match(url.pathname, /\/dsp\/[a-z-]+\.wasm$/);
    return new Response(Uint8Array.from(await readFile(url)));
  });
  const { project, lib, clip } = example();
  const other = newTrack('audio', 2);
  project.tracks.splice(1, 0, other);
  const take = applyClipWarp(newClip(other.id, 0, 2), movePin(addPin(newWarp(0.5, 2), 0.25).edit, 1, 0.55), lib);
  const spare = newClip(other.id, 0, 6);
  project.clips.push(take, spare);
  const all = matchInputs(project, lib);
  const inputs = await Promise.all(
    all.map(async (t) => ({ ...t, audio: await clipAudio(t.clip, lib, signal, () => {}) })),
  );
  const map = [
    { x: 0, y: 0 },
    { x: 1, y: 1.1 },
    { x: 2, y: 2.1 },
  ];
  const result: MatchResult = {
    reference: 1,
    inputs,
    choices: {
      2: [
        { seconds: 0.4, map, score: 0.99 },
        { seconds: -0.1, score: 0.9 },
      ],
      3: [],
    },
  };
  const plan = matchPlan(result, {}, lib);
  const after = matchedProject(project, plan.changes);
  near(after.clips[0].start, 0.4);
  near(after.clips[1].start, 0);
  assert.equal(after.clips[2], spare);
  assert.equal(project.clips[0], clip);
  assert.equal(project.clips[1].start, 2);
  const warp = after.clips[1].warp;
  assert.equal(warp.sourceStart, 0.5);
  assert.equal(warp.pins.length, 4);
  near(clipLength(after.clips[1], lib), 2.1);
  near(mapTime(mapping(warp, rate), 0.5), 0.605, 0.00001);
  assert.equal(auditionProject(project, new Set([clip.id, take.id]), plan.changes).clips.length, 2);
  const choice = matchPlan(result, { 2: 1 }, lib);
  near(choice.changes.get(take.id).start, 0.1);
  assert.equal(choice.changes.get(take.id).warp, take.warp);
  const loudness = matchPlan({ reference: 1, inputs, loudness: { 1: -14, 2: -19.25 } }, {}, lib);
  near(loudness.changes.get(take.id).gain, 5.25);
});

test('Match preserves varispeed and preview ignores solo/mute curves without changing the live project', async () => {
  const { project, lib, t, clip, audio } = example();
  t.mix.curves.mute = [{ time: 0, value: 1 }];
  t.mute = true;
  const b = newTrack('audio', 2);
  b.mix.curves.solo = [{ time: 0, value: 1 }];
  b.solo = true;
  project.tracks.splice(1, 0, b);
  const other = applyClipWarp(
    newClip(b.id, 0),
    { ...newWarp(0, 4), percent: 120, preserve: false, algorithm: 'music' },
    lib,
  );
  project.clips.push(other);
  const inputs = matchInputs(project, lib).map((t) => ({ ...t, audio }));
  const map = [
    { x: 0, y: 0 },
    { x: 2, y: 2.02 },
    { x: 4.8, y: 4.8 },
  ];
  const result: MatchResult = { reference: 1, inputs, choices: { 2: [{ seconds: 0.1, map, score: 0.99 }] } };
  const plan = matchPlan(result, {}, lib);
  assert.equal(plan.changes.get(other.id).warp.algorithm, 'music');
  assert.equal(plan.changes.get(other.id).warp.preserve, false);
  const preview = auditionProject(project, new Set([clip.id]), plan.changes);
  const m = new Mixer(buildPlan(preview, lib, rate), new Map([[0, [audio.read(0, 0, audio.length)]]]), 128);
  m.process(2000, 128);
  assert.ok(m.master.left.some((x) => Math.abs(x) > 0.3));
  assert.equal(b.mix.curves.solo.length, 1);
  assert.equal(t.mix.curves.mute.length, 1);
  assert.ok(t.mute && b.solo);
});
