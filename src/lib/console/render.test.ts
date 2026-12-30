import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PcmAudio } from '../dsp/pcm';
import {
  newClip,
  newTrack,
  newProject,
  newStrip,
  MASTER,
  splitClip,
  trimClip,
  punchLane,
  addTrack,
  removeTrack,
  withPoint,
  snapped,
  type Library,
} from './model';
import { canRoute, buildPlan, neededMedia, revisionOf, sessionPlan, planChanges, mergeChanges, isolate } from './graph';
import { Mixer, renderRange, warmInserts } from './render';
const rate = 48000;
function fixture() {
  const p = newProject(),
    lib: Library = new Map();
  const a = newTrack('audio', 1),
    b = newTrack('audio', 2),
    bus = newTrack('bus', 1),
    aux = newTrack('aux', 1);
  const master = p.tracks[0];
  p.tracks = [a, b, bus, aux, master];
  // Deliberately opposite polarity so leaks or doubled paths are evident.
  const bank = new Map([0.5, -0.25].map((v, i) => [i, [new Float32Array(rate).fill(v)]]));
  for (const [id, planes] of bank) {
    const buffer = PcmAudio.fromChannels(planes, rate);
    lib.set(id, { id, name: 'source', color: '#000000', version: '1', buffer });
    p.clips.push(newClip(p.tracks[id].id, id));
  }
  const graph = () => buildPlan(p, lib, rate);
  const process = (at = 0, n = 128) => {
    const mixer = new Mixer(graph(), bank);
    mixer.process(at, n);
    return mixer.master;
  };
  return { p, a, b, bus, aux, master, bank, lib, graph, process };
}
const near = (x: number, y: number) => assert.ok(Math.abs(x - y) < 1e-7, x + ' != ' + y);
test('one summing path at unity and no hard clip in floating point', () => {
  const { a, process } = fixture();
  near(process().left[0], 0.25);
  a.mix.gain = 12;
  near(process().left[0], 0.5 * 10 ** 0.6 - 0.25);
  a.mix.pan = 100;
  a.mix.invert = true;
  near(process().left[0], -0.25);
  near(process().right[0], -0.5 * 10 ** 0.6 - 0.25);
});
test('topological routing, pre/post sends, solo and mute', () => {
  const { a, b, aux, bus, process, p } = fixture();
  p.tracks.reverse();
  a.output = bus.id;
  bus.mix.gain = -6.02059991328;
  b.mix.gain = -90;
  b.sends = [{ to: aux.id, pre: true, gain: 0 }];
  near(process().left[0], 0);
  b.sends[0].pre = false;
  near(process().left[0], 0.25);
  b.sends[0].pre = true;
  aux.solo = true;
  near(process().left[0], -0.25);
  b.mute = true;
  near(process().left[0], 0);
  aux.solo = false;
  b.mute = false;
  a.solo = true;
  near(process().left[0], 0.25);
  a.solo = false;
  b.mix.gain = 0;
  a.sends = [{ to: aux.id, pre: false, gain: 0 }];
  aux.solo = true;
  near(process().left[0], 0.25);
});
test('feedback including disabled, indirect and parallel outputs is rejected', () => {
  const { p, bus, aux, graph, a } = fixture();
  assert.equal(canRoute(p.tracks, bus.id, aux.id), true);
  assert.equal(canRoute(p.tracks, bus.id, a.id), false);
  assert.equal(canRoute(p.tracks, MASTER, bus.id), false);
  bus.output = aux.id;
  assert.equal(canRoute(p.tracks, aux.id, bus.id), false);
  aux.sends = [{ to: bus.id, pre: false, gain: -90 }];
  assert.throws(graph, /feedback/);
  assert.equal(removeTrack(p, aux.id).tracks.find((t) => t.id === bus.id).output, MASTER);
  assert.equal(addTrack(newProject(), bus).tracks[1].kind, 'master');
});
test('untrimmed edits follow source length, trims keep the offset and split preserves the sample grid', () => {
  const { p, lib, bank, a, graph } = fixture();
  const s = bank.get(0)[0];
  for (let i = 0; i < s.length; i++) s[i] = i;
  const clip = p.clips[0];
  clip.start = 0.123456;
  clip.offset = 0.03124;
  const time = 0.393891;
  const split = splitClip(p, lib, clip.id, time);
  const next = buildPlan(split, lib, rate);
  const [first, second] = next.channels.find((c) => c.id === a.id).voices;
  assert.equal(first.last, second.first);
  assert.equal(first.delta, second.delta);
  const m1 = new Mixer(graph(), bank),
    m2 = new Mixer(next, bank);
  m1.process(first.last - 60, 128);
  m2.process(first.last - 60, 128);
  assert.deepEqual(m1.master.left, m2.master.left);
  assert.equal(trimClip(clip, lib, 'left', 0.25).start, 0.25);
  near(trimClip(clip, lib, 'right', 0.6).length, 0.6 - clip.start);
  assert.equal(second.last, Math.round((1 + clip.start - clip.offset) * rate));
  lib.get(0).buffer = PcmAudio.fromChannels([new Float32Array(rate * 2)], rate);
  assert.equal(graph().frames, second.last + rate);
});
test('gain and pan automation, clip envelope and beat snap', () => {
  const { p, a, b, process } = fixture();
  b.mute = true;
  a.mix.curves.gain = withPoint([{ time: 0, value: 0 }], { time: 1, value: -12 });
  a.mix.curves.pan = withPoint([], { time: 0.5, value: 50 });
  near(process(rate / 2).left[0], 0.5 * Math.SQRT1_2 * 10 ** (-6 / 20));
  p.clips[0].fadeIn = 0.5;
  near(process().left[0], 0);
  p.snap = 4;
  near(snapped(1.18, p), 1);
  near(snapped(1.18, p, true), 1.18);
});
test('edited return substitutes for upstream processing, reverts cleanly and responds to downstream mix', () => {
  const { p, a, b, bus, process, bank, lib, graph } = fixture();
  b.mute = true;
  a.output = bus.id;
  bus.mix.gain = -6.02059991328;
  const edit = [new Float32Array(rate).fill(0.125)];
  bank.set(2, edit);
  lib.set(2, {
    id: 2,
    name: 'Print',
    color: '#fff',
    version: '1',
    buffer: PcmAudio.fromChannels(edit, rate),
    print: { base: '1', track: bus.id, revision: 'a' },
  });
  near(process().left[0], 0.25);
  lib.get(2).version = '2';
  near(process().left[0], 0.125);
  bus.edited = newStrip();
  bus.edited.pan = 100;
  near(process().left[0], 0);
  near(process().right[0], 0.125);
  bus.live = true;
  near(process().left[0], 0.25);
  const before = revisionOf(graph(), lib, bus.id);
  p.bpm = 80;
  b.mix.pan = 80;
  assert.equal(revisionOf(graph(), lib, bus.id), before);
  a.mix.pan = 70;
  assert.notEqual(revisionOf(graph(), lib, bus.id), before);
  assert.deepEqual([...neededMedia(graph())], [0, 1]);
});
test('insert path is independent of callback quantum and preserves effect tails', () => {
  const { a, p, graph, bank } = fixture();
  Object.assign(a.mix.fx, { highpass: 50, mid: 4, ratio: 3, delayMs: 20, echo: 22, room: 40 });
  const g = graph();
  assert.ok(g.frames > rate);
  const collect = (size: number) => {
    const mixer = new Mixer(g, bank),
      out = new Float32Array(rate + 1024);
    for (let i = 0; i < out.length; i += size) {
      const n = Math.min(size, out.length - i);
      mixer.process(i, n);
      out.set(mixer.master.left.subarray(0, n), i);
    }
    return out;
  };
  const out = collect(128);
  assert.deepEqual(out, collect(777));
  assert.ok(out.every(Number.isFinite));
  assert.ok(out.slice(rate).some((v) => Math.abs(v) > 1e-6));
  p.tail = 0;
  assert.equal(graph().frames, rate);
});

test('one punch is a non-destructive splice on just the armed lane', () => {
  const { p, a, b, lib, bank } = fixture();
  const at = 0.125,
    end = 0.625;
  const take = { ...newClip(a.id, 1, at), length: end - at };
  const out = punchLane(p, lib, a.id, at, end, 0, take);
  const halves = out.clips.filter((c) => c.source === 0);
  assert.equal(halves.length, 2);
  assert.equal(halves[0].length, at);
  assert.equal(halves[1].offset, end);
  assert.equal(halves[1].length, null);
  assert.notEqual(halves[0].id, halves[1].id);
  assert.equal(p.clips[0].length, null);
  assert.equal(
    out.clips.find((c) => c.track === b.id),
    p.clips[1],
  );
  const mixer = new Mixer(buildPlan(out, lib, rate), bank);
  mixer.process(at * rate - 1, 2);
  near(mixer.master.left[0], 0.25);
  near(mixer.master.left[1], -0.5);
  mixer.process(end * rate - 1, 2);
  near(mixer.master.left[0], -0.5);
  near(mixer.master.left[1], 0.25);
  const smooth = punchLane(p, lib, a.id, at, end, 0.004, take);
  assert.equal(smooth.clips[0].length, at + 0.004);
  assert.equal(smooth.clips.at(-1).fadeIn, 0.004);
  assert.equal(smooth.clips[1].start, end - 0.004);
  assert.equal(smooth.clips.at(-1).fadeOut, 0.004);
  const preRoll = punchLane(p, lib, a.id, at, Infinity);
  assert.equal(preRoll.clips[0].length, at);
  assert.equal(preRoll.clips.length, 2);
});

test('fader messages omit unchanged clip lists and still reconcile lane moves and new edits', () => {
  const { p, lib, bank, a, b } = fixture();
  const first = sessionPlan(p, lib, rate);
  const updated = { ...p, tracks: p.tracks.map((t) => (t === a ? { ...a, mix: { ...a.mix, gain: -12 } } : t)) };
  const next = sessionPlan(updated, lib, rate);
  const delta = structuredClone(planChanges(next, first));
  assert.equal(delta.channels.find((c) => c.id === a.id).voices, undefined);
  const merged = mergeChanges(first, delta);
  assert.deepEqual(merged, next);
  const mixer = new Mixer(first, bank);
  mixer.update(merged);
  mixer.process(0, 512);
  near(mixer.master.left[511], 0.5 * 10 ** -0.6 - 0.25);
  const moved = sessionPlan({ ...p, clips: [{ ...p.clips[0], track: b.id }] }, lib, rate);
  const message = planChanges(moved, merged);
  assert.deepEqual(mergeChanges(merged, message), moved);
  mixer.update(moved);
  mixer.process(0, 128);
  near(mixer.master.left[127], 0.5);
});
test('dragging a clip sends only the affected lane and no unrelated insert changes', () => {
  const { p, lib, a } = fixture();
  const first = sessionPlan(p, lib, rate);
  assert.equal(sessionPlan(p, lib, rate), first);
  for (const patch of [
    { start: 0.8 },
    { offset: 0.1 },
    { gain: -4 },
    { fadeIn: 0.05 },
    { fadeOut: 0.02 },
    { muted: true },
  ]) {
    const changed = { ...p, clips: [{ ...p.clips[0], ...patch }, p.clips[1]] };
    const plan = sessionPlan(changed, lib, rate);
    const revision = structuredClone(planChanges(plan, first));
    assert.deepEqual(
      revision.channels.map((c) => c.id),
      [a.id],
    );
    assert.deepEqual(mergeChanges(first, revision), buildPlan(changed, lib, rate));
  }
});
test('seek into a dense arrangement keeps active overlapping clips and skips earlier cuts', () => {
  const { p, lib, a, bank } = fixture();
  const pieces = Array.from({ length: 1000 }, (_, i) => ({ ...newClip(a.id, 0, i / 1000), length: 0.001 }));
  p.clips = [...pieces.reverse(), newClip(a.id, 1, 0.5)];
  const mix = new Mixer(buildPlan(p, lib, rate), bank);
  for (const first of [4800, 32001, 35010, 8, 23851, 23999, 47488]) {
    mix.process(first, 510);
    for (let j = 0; j < 510; j++) near(mix.master.left[j], first + j >= 24000 ? 0.25 : 0.5);
  }
});

test('gain ramps follow linear dB at each frame and repeat bit exactly across seeks and callback sizes', () => {
  const { a, b, bank, graph } = fixture();
  b.mute = true;
  const start = 127,
    end = rate - 21;
  a.mix.curves.gain = [
    { time: start / rate, value: -90 },
    { time: end / rate, value: 12 },
  ];
  const plan = graph();
  const mix = new Mixer(plan, bank, rate);
  mix.process(0, rate);
  const other = new Mixer(plan, bank);
  for (let at = 0; at < rate; at += 213) {
    const size = Math.min(rate - at, 213);
    other.process(at, size);
    for (let i = 0; i < size; i++) {
      const frame = at + i;
      const sample = mix.master.left[frame];
      const expected =
        frame <= start ? 0 : 0.5 * 10 ** ((-90 + 102 * Math.min(1, (frame - start) / (end - start))) / 20);
      assert.ok(Math.abs(sample - expected) < 3e-14);
      assert.equal(other.master.left[i], sample);
    }
  }
});
test('a selected bus range nulls against a full render including prior delay, EQ and compressor history', () => {
  const { a, bus, bank, graph } = fixture();
  a.output = bus.id;
  a.mix.curves.gain = [
    { time: 0, value: -9 },
    { time: 0.8, value: 0 },
  ];
  Object.assign(bus.mix.fx, {
    highpass: 30,
    mid: -2.5,
    echo: 64,
    delayMs: 204,
    feedback: 44,
    room: 12,
    ratio: 3,
    threshold: -24,
  });
  const plan = graph();
  const { first, end } = renderRange(plan, { start: 0.41513, end: 0.455 });
  const all = new Mixer(plan, bank, 48000);
  all.process(0, end);
  const focused = isolate(plan, bus.id);
  assert.deepEqual([...neededMedia(focused)], [0]);
  const portion = new Mixer(focused, bank);
  warmInserts(portion, first, () => {});
  portion.process(first, end - first);
  for (let j = 0; j < end - first; j++) {
    assert.equal(portion.nodes.get(bus.id).left[j], all.nodes.get(bus.id).left[first + j]);
    assert.equal(portion.nodes.get(bus.id).right[j], all.nodes.get(bus.id).right[first + j]);
  }
  assert.throws(() => renderRange(plan, { start: plan.frames / rate, end: 999 }), /outside/);
});

test('moving delay time retains the line, and changing EQ does not step the output', () => {
  const { a, b, bank, graph } = fixture();
  b.mute = true;
  a.mix.fx.echo = 100;
  a.mix.fx.delayMs = 10;
  a.mix.fx.feedback = 0;
  const mixer = new Mixer(graph(), bank);
  mixer.process(0, 1600);
  a.mix.fx.delayMs = 15;
  mixer.update(graph());
  mixer.process(1600, 768);
  assert.ok(mixer.master.left.subarray(0, 768).every((v) => v === 0.5));
  a.mix.fx.echo = 0;
  a.mix.fx.highpass = 100;
  mixer.update(graph());
  mixer.process(2368, 2048);
  near(mixer.master.left[0], 0.5);
  near(mixer.master.left[2047], 0);
  let largest = 0;
  for (let i = 1; i < 2048; i++) largest = Math.max(largest, Math.abs(mixer.master.left[i] - mixer.master.left[i - 1]));
  assert.ok(largest < 0.025);
});

test('half-frame placements preserve both end samples and do not slip after repeated sub-frame splits', () => {
  const { p, lib, bank, graph, a } = fixture();
  const data = bank.get(0)[0];
  for (let i = 0; i < rate; i++) data[i] = i + 1;
  for (const first of [0, 9, rate * 7, 23 * 3600 * rate]) {
    const origin = (first + 0.5) / rate;
    const cut = { ...p.clips[0], start: origin };
    p.clips = [cut];
    const whole = graph();
    const t = whole.channels.find((c) => c.id === a.id).voices[0];
    assert.equal(t.first, first + 1);
    assert.equal(t.delta, -t.first);
    assert.equal(t.last, first + 1 + rate);
    const split = splitClip(p, lib, cut.id, origin + 0.211234);
    const split2 = splitClip(split, lib, split.clips.at(-1).id, origin + 0.61801);
    const plan = buildPlan(split2, lib, rate);
    const parts = plan.channels.find((c) => c.id === a.id).voices;
    assert.deepEqual(
      parts.map((v) => v.delta),
      [t.delta, t.delta, t.delta],
    );
    const mixer = new Mixer(plan, bank);
    for (const j of [t.first, parts[1].first, parts[2].first, t.last]) {
      mixer.process(j - 1, 2);
      assert.equal(mixer.master.left[0], j - t.first);
      assert.equal(mixer.master.left[1], j === t.last ? 0 : j - t.first + 1);
    }
  }
});

test('a live routing revision can add, reorder, change just one curve, clear it, bypass FX, delete and undo', () => {
  const { p, lib, bank, a, b, bus, aux } = fixture();
  const mix = { ...a.mix, curves: { gain: [{ time: 0, value: 3 }], pan: [{ time: 1, value: -20 }] } };
  const patched = (next: typeof mix) => ({ ...p, tracks: p.tracks.map((t) => (t === a ? { ...t, mix: next } : t)) });
  let current = sessionPlan(patched(mix), lib, rate);
  const initial = structuredClone(current);
  const mixer = new Mixer(initial, bank);
  const publish = (project: typeof p) => {
    const next = sessionPlan(project, lib, rate);
    const revision = structuredClone(planChanges(next, current));
    const applied = mergeChanges(mixer.plan, revision);
    assert.deepEqual(applied, next);
    mixer.update(applied);
    mixer.process(0, 480);
    assert.ok(Number.isFinite(mixer.master.left[479]));
    current = next;
    return revision;
  };
  const alternate = { ...mix, curves: { ...mix.curves, gain: [{ time: 0, value: 1 }] } };
  const delta = publish(patched(alternate));
  assert.deepEqual(delta.channels, [{ id: a.id, strip: { curves: { gain: alternate.curves.gain } } }]);
  assert.equal(mixer.plan.channels[0].strip.curves.pan, initial.channels[0].strip.curves.pan);
  const clean = { ...alternate, curves: { ...alternate.curves, gain: [] } };
  assert.deepEqual(publish(patched(clean)).channels[0].strip.curves, { gain: [] });
  const fx = { ...clean, fx: { ...mix.fx, highpass: 100, mid: -3 } };
  publish(patched(fx));
  publish(patched({ ...fx, fx: { ...fx.fx, enabled: false } }));
  const extra = newTrack('bus', 2);
  const routed = {
    ...p,
    tracks: [b, { ...a, output: extra.id }, { ...extra, output: bus.id }, aux, bus, p.tracks.at(-1)],
  };
  assert.ok(publish(routed).order);
  assert.ok(publish(removeTrack(routed, extra.id)).order);
  publish(routed);
  publish(patched(mix));
  assert.deepEqual(mixer.plan, initial);
});

test('seeking reuses every strip and clears compressor, crossfade, room and delay memory exactly', () => {
  const { a, b, bank, graph } = fixture();
  b.mute = true;
  Object.assign(a.mix.fx, {
    highpass: 20,
    mid: 2,
    ratio: 4,
    threshold: -30,
    delayMs: 8,
    echo: 54,
    feedback: 77,
    room: 25,
    makeup: 2,
  });
  const mixer = new Mixer(graph(), bank);
  const channels = mixer.channels;
  for (let i = 0; i < 90; i++) mixer.process(128 * i, 128);
  // Interrupt a live transition in every stateful stage.
  Object.assign(a.mix.fx, { highpass: 42, mid: -6, delayMs: 40, echo: 65, room: 30, makeup: -4 });
  a.mix.gain = -9;
  const plan = graph();
  mixer.update(plan);
  mixer.process(1024, 111);
  mixer.update(plan, true);
  const clean = new Mixer(plan, bank);
  assert.equal(mixer.channels, channels);
  for (let i = 0; i < 22; i++) {
    clean.process(3000 + i * 257, 257);
    mixer.process(3000 + i * 257, 257);
    for (const name of ['left', 'right'] as const)
      assert.deepEqual(mixer.master[name].subarray(0, 257), clean.master[name].subarray(0, 257));
  }
});

test('silent lanes sleep only after the filters, compressor and longest delay have drained', () => {
  const { p, a, bank, lib, graph } = fixture();
  Object.assign(a.mix.fx, {
    highpass: 52,
    mid: -5,
    ratio: 4,
    threshold: -30,
    release: 32,
    echo: 68,
    feedback: 7,
    delayMs: 102,
    room: 27,
    decay: 0.15,
  });
  const length = rate * 6;
  const input = new Float32Array(length);
  input.fill(0.7, 0, 1536);
  input.fill(0.4, length - 1536);
  bank.set(0, [input]);
  lib.get(0).buffer = PcmAudio.fromChannels([input], rate);
  p.clips = [newClip(a.id, 0)];
  const continuous = new Mixer(graph(), bank);
  const short = 1536 / rate;
  p.clips[0].length = short;
  p.clips.push({ ...newClip(a.id, 0, 6 - short), offset: 6 - short });
  const gaps = new Mixer(graph(), bank);
  let slept = 0,
    echo = 0,
    delta = 0;
  for (let i = 0; i < length; i += 128) {
    continuous.process(i, 128);
    gaps.process(i, 128);
    if (!gaps.nodes.get(a.id).dirty) slept++;
    for (let j = 0; j < 128; j++) {
      if (i > rate * 0.102 && i < rate * 0.125) echo = Math.max(echo, Math.abs(gaps.master.left[j]));
      delta = Math.max(
        delta,
        Math.abs(gaps.master.left[j] - continuous.master.left[j]),
        Math.abs(gaps.master.right[j] - continuous.master.right[j]),
      );
    }
  }
  assert.ok(echo > 0.001);
  assert.ok(slept > rate / 128);
  assert.ok(delta < 1e-25, 'peak difference ' + delta);
});
test('muted send plateaus sleep without swallowing a one-sample accent or truncating its ringing tail', () => {
  const { a, aux, graph, bank } = fixture();
  a.sends = [{ to: aux.id, pre: false, gain: 0 }];
  const frames = [0, 1015, 1016, 1017, 11000];
  a.mix.curves['send.' + aux.id + '.gain'] = frames.map((v) => ({ time: v / rate, value: v === 1016 ? 0 : -90 }));
  Object.assign(aux.mix.fx, { resonance: 100, ringTime: 0.1 });
  const m = new Mixer(graph(), bank, 128);
  const bus = m.channels.find((c) => c.id === aux.id);
  for (let i = 0; i < 7; i++) {
    m.process(i * 128, 128);
    assert.equal(bus.dirty, 0);
  }
  m.process(896, 128);
  assert.ok(bus.left.slice(0, 121).every((v) => v === 0));
  assert.ok(bus.left.slice(121).some((v) => Math.abs(v) > 0.00001));
  m.process(1024, 128);
  assert.ok(bus.left.some((v) => Math.abs(v) > 0.00001));
  for (let i = 9; i < 152; i++) m.process(i * 128, 128);
  assert.equal(bus.dirty, 0);
});
