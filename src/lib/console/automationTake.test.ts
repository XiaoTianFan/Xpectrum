import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AutomationTake, type Punch } from './automationTake';
import { AutomationRecorder, type AutomationSession } from './automationRecorder';
import { sessionPlan, planChanges, mergeChanges, transferChanges, AudioEditBuffers } from './graph';
import { AutomationClock, publishCursor } from './automationClock';
import type { Clock } from './processor';
import { automationParameters, validLane } from './automation';
import { AutomationStroke } from './automationStroke';
import { newProject, newTrack, valueAt, type Library, type Project, type Point } from './model';
import { toggleAt } from './curveEdit';
import { factorySample } from './sampleBank';
import { chordDefault, melodyDefault, starterSequence } from './midiDevices';
import { archive, readArchive } from './project';

const at = (time: number, lap = 0, start = 0, end = 12): Punch => ({ time, start, end, lap });
const pt = (time: number, value: number) => ({ time, value });
const read = (p: Point[], t: number) => valueAt(p, t, 0);
function setup() {
  const project = newProject();
  const [master] = project.tracks;
  const bus = newTrack('bus', 1);
  const voice = newTrack('audio', 1);
  const synth = newTrack('instrument', 1);
  const aux = newTrack('aux', 1);
  voice.output = bus.id;
  voice.sends.push({ to: aux.id, pre: false, gain: -12 });
  project.tracks.unshift(bus, voice, synth, aux);
  const library: Library = new Map();
  const take = new AutomationTake(project, library);
  const get = (id: string, key: string) => take.view.tracks.find((t) => t.id === id).mix.curves[key];
  return { library, project, voice, bus, master, synth, aux, take, get };
}

test('Read is non-writing, Touch releases controls independently and Latch holds after release', () => {
  const { project, master, bus, voice, take, get } = setup();
  const old = (master.mix.curves.gain = [pt(0, -10), pt(2.3, -5.4), pt(5, 0)]);
  const one = Symbol(),
    two = Symbol();
  assert.equal(take.input(voice.id, 'read', at(1), { gain: -80 }, one), false);
  assert.equal(take.view, project);
  take.input(master.id, 'touch', at(1), { gain: -40 }, one);
  take.input(bus.id, 'latch', at(1.1), { pan: 70 }, two);
  take.input(master.id, 'touch', at(1.2), { pan: -80 }, two);
  assert.equal(read(get(master.id, 'gain'), 3), -40);
  take.release(at(2.5), one);
  assert.deepEqual(take.writing, { [master.id]: ['pan'], [bus.id]: ['pan'] });
  const gain = get(master.id, 'gain');
  assert.equal(gain[0], old[0]);
  assert.equal(gain.at(-1), old.at(-1));
  assert.equal(read(gain, 0.95), read(old, 0.95));
  assert.equal(read(gain, 2.4), -40);
  assert.ok(read(gain, 2.55) < -15 && read(gain, 2.55) > -35);
  assert.ok(Math.abs(read(gain, 3) - read(old, 3)) < 1e-12);
  take.release(at(3), two);
  assert.equal(read(get(master.id, 'pan'), 3.3), 0);
  assert.equal(read(get(bus.id, 'pan'), 4.1), 70);
  take.punchOut(at(5));
  assert.deepEqual(take.writing, {});
  assert.equal(get(voice.id, 'gain'), voice.mix.curves.gain);
  assert.deepEqual(master.mix.curves.gain, old);
});

test('Write flattens only active envelopes over the played interval and preserves bypassed lanes', () => {
  const { master, aux, take, get } = setup();
  const old = (master.mix.curves.pan = [pt(1, 9), pt(1.8, 60), pt(2, 55), pt(3, 22), pt(5, -10)]);
  master.mix.bypassed = { gain: [pt(2, 4)] };
  master.mix.curves['fx.ratio'] = [pt(0, 3), pt(5, 8)];
  take.write(master.id, at(1.8));
  assert.deepEqual(take.writing[master.id], ['pan', 'fx.ratio']);
  assert.equal(take.input(master.id, 'write', at(2), { gain: 2 }), false);
  take.input(master.id, 'write', at(3), { 'fx.ratio': 12 });
  take.input(aux.id, 'latch', at(3.1), { 'fx.room': 30 });
  take.punchOut(at(4), master.id);
  const result = get(master.id, 'pan');
  assert.ok(Math.abs(read(result, 1.3) - read(old, 1.3)) < 1e-12);
  assert.equal(read(result, 3.5), 60);
  assert.ok(Math.abs(read(result, 4.7) - read(old, 4.7)) < 1e-12);
  assert.equal(get(master.id, 'gain'), master.mix.curves.gain);
  assert.equal(read(get(master.id, 'fx.ratio'), 2.8), 4.8);
  assert.equal(read(get(master.id, 'fx.ratio'), 3.6), 12);
  assert.equal(take.view.tracks.at(-1).mix.bypassed, master.mix.bypassed);
  assert.deepEqual(take.writing, { [aux.id]: ['fx.room'] });
});

test('multiple grabs preserve intervening plateaus, including the return to the unrecorded value', () => {
  const { voice, take, get } = setup();
  const t = Symbol();
  take.input(voice.id, 'touch', at(0.1), { gain: -4 }, t);
  take.release(at(0.2), t);
  take.input(voice.id, 'touch', at(0.7), { gain: -15 }, t);
  take.input(voice.id, 'touch', at(3.7), { gain: 7 }, t);
  take.release(at(4), t);
  const curve = get(voice.id, 'gain');
  for (const [time, value] of [
    [0.04, 0],
    [0.12, -4],
    [0.5, 0],
    [3.5, -15],
    [3.99, 7],
    [4.8, 0],
  ])
    assert.equal(read(curve, time), value);
});

test('loop carry overwrites only played spans and a held value across skipped laps stays bounded', () => {
  const { bus, take, get } = setup();
  const span = (t: number, lap = 0) => at(t, lap, 1, 3);
  const t = Symbol();
  const old = (bus.mix.curves.gain = [pt(0, 5), pt(1, 1), pt(2, -8), pt(3, -1), pt(4, 4)]);
  take.input(bus.id, 'touch', span(2.5), { gain: -20 }, t);
  take.input(bus.id, 'touch', span(1.2, 1), { gain: -10 }, t);
  take.release(span(1.3, 1), t);
  const result = get(bus.id, 'gain');
  assert.equal(read(result, 1.1), -20);
  assert.equal(read(result, 1.25), -10);
  assert.equal(read(result, 2), -8);
  assert.equal(read(result, 2.9), -20);
  assert.equal(read(result, 3.2), read(old, 3.2));
  take.input(bus.id, 'latch', span(2, 1), { gain: -30 });
  take.punchOut(span(1.9, 10000));
  const longer = get(bus.id, 'gain');
  assert.ok(longer.length < 20);
  assert.equal(read(longer, 1.5), -30);
  assert.equal(read(longer, 2.5), -30);
  assert.equal(read(longer, 3.1), read(old, 3.1));
});

test('first fader ride covers the entire range from a static muted channel, keeps existing offsets intact', () => {
  const { bus, voice, take, get } = setup();
  voice.mix.gain = -90;
  bus.mix.pan = -30;
  bus.mix.curves.pan = [pt(0, 2), pt(5, 22)];
  take.input(voice.id, 'latch', at(1), { gain: 9 });
  take.input(bus.id, 'latch', at(1), { pan: 60 });
  take.punchOut(at(4));
  assert.equal(read(get(voice.id, 'gain'), 0.2), -90);
  assert.equal(read(get(voice.id, 'gain'), 3.9), 9);
  assert.equal(read(get(voice.id, 'gain'), 6), -90);
  assert.equal(voice.mix.gain, -90);
  assert.equal(take.view.tracks.find((t) => t.id === voice.id).mix.gain, 0);
  assert.equal(read(get(bus.id, 'pan'), 2.1), 90);
  assert.equal(take.view.tracks.find((t) => t.id === bus.id).mix.pan, -30);
});

test('a switch in Touch writes a discrete hit and an automated send remains tied to its destination', async () => {
  const { voice, aux, take, library, get } = setup();
  const send = 'send.' + aux.id;
  take.input(voice.id, 'touch', at(1), { mute: 1 });
  take.input(voice.id, 'latch', at(1.1), { [send + '.pre']: 1, [send + '.gain']: 5 });
  take.punchOut(at(2.6));
  assert.equal(toggleAt(get(voice.id, 'mute'), 1.15, 0), 1);
  assert.equal(toggleAt(get(voice.id, 'mute'), 1.9, 0), 0);
  assert.equal(read(get(voice.id, send + '.gain'), 1.5), 5);
  const signal = new AbortController().signal;
  const file = await archive(take.view, library, 'Automation', signal, () => {});
  const loaded = await readArchive(file, signal, () => {});
  assert.deepEqual(
    loaded.project.tracks.find((t) => t.id === voice.id).mix.curves,
    take.view.tracks.find((t) => t.id === voice.id).mix.curves,
  );
});

test('streaming thinning bounds interpolation error and constant or straight moves do not fill the project', () => {
  const t = newTrack('audio', 1);
  const p = automationParameters(t, t.mix)[0];
  const line = new AutomationStroke(p, [], 0, 0, 0);
  for (let i = 1; i <= 10000; i++) line.move(i / 120, -0.005 * i);
  const result = line.finish(3000, 'stop');
  assert.ok(result.length <= 5);
  assert.equal(read(result, 2300), -50);
  const gesture = new AutomationStroke(p, [], 0, -10, 0);
  const ref = Array.from({ length: 8000 }, (_, i) =>
    pt(i / 180, -10 + 6 * Math.sin(i / 137) + 0.004 * Math.sin(i * 2)),
  );
  for (const { time, value } of ref) gesture.move(time, value);
  const curve = gesture.finish(60, 'stop');
  for (const { time, value } of ref) assert.ok(Math.abs(read(curve, time) - value) <= 0.020401);
  assert.ok(curve.length < ref.length / 8);
  assert.ok(validLane('gain', curve, t));
});

test('clock snapshots work above 32 bits, interpolate fallback frames, and reject old serials across seeks', () => {
  const rate = 96000;
  const bounds = { rate, frames: rate * 70000, loop: false, start: rate, end: 3 * rate };
  const shared = new AutomationClock(true);
  shared.reset(3, 0, 0, rate);
  publishCursor(shared.cursor, 3, 54000 * rate, 0);
  assert.equal(shared.read(bounds, 0).time, 54000);
  shared.reset(4, rate, 20, rate);
  assert.equal(shared.read(bounds, 20.5).time, 1);
  publishCursor(shared.cursor, 4, rate + 128, 0);
  assert.equal(shared.read(bounds, 21).time, (rate + 128) / rate);
  Atomics.add(shared.cursor, 0, 1);
  shared.cursor[2] = 7;
  assert.equal(shared.read(bounds, 22).time, (rate + 128) / rate);
  const clock = new AutomationClock(false);
  clock.reset(1, rate, 3, rate);
  clock.report({ serial: 1, position: rate * 2.99, lap: 7, contextFrame: 9 * rate } as Clock, 9.01, rate);
  const latest = clock.read({ ...bounds, loop: true }, 9.03);
  assert.equal(latest.lap, 8);
  assert.equal(latest.time, 1.02);
});

test('a multitrack pass commits atomically and disarms Write, including when returning to Read mid-playback', () => {
  const { master, bus, project, library } = setup();
  const state: AutomationSession & { project: Project; library: Library } = {
    project,
    library,
    rolling: false,
    writing: {},
    modes: {},
  };
  const edits: Project[] = [];
  const rec = new AutomationRecorder(
    () => state,
    (next) => Object.assign(state, next),
    (next, result) => {
      if (result !== state.project) edits.push(result);
      Object.assign(state, next, { project: result });
    },
  );
  master.mix.curves.pan = [pt(0, 0), pt(6, 60)];
  rec.mode(master.id, 'write');
  rec.mode(bus.id, 'latch');
  let now = 1;
  rec.begin(() => at(now));
  assert.equal(read(state.monitor.tracks.at(-1).mix.curves.pan, 2), 10);
  now = 1.5;
  rec.input(bus.id, { gain: -30 });
  now = 2;
  rec.mode(bus.id, 'read');
  assert.equal(edits.length, 0);
  now = 4;
  rec.finish();
  assert.equal(edits.length, 1);
  assert.equal(state.monitor, undefined);
  assert.deepEqual(state.modes, {});
  assert.equal(read(state.project.tracks.at(-1).mix.curves.pan, 3), 10);
  assert.equal(read(state.project.tracks[0].mix.curves.gain, 1.8), -30);
  assert.equal(read(state.project.tracks[0].mix.curves.gain, 3), 0);
});

test('seeking carries held controls, never joins the unplayed gap and remains one take', () => {
  const { master, project, library, voice } = setup();
  const state = { project, library, rolling: false, writing: {}, modes: {} } as AutomationSession & {
    project: Project;
    library: Library;
  };
  const commits = [];
  const rec = new AutomationRecorder(
    () => state,
    (next) => Object.assign(state, next),
    (next, result) => {
      commits.push(result);
      Object.assign(state, next, { project: result });
    },
  );
  master.mix.curves.pan = [pt(0, 0), pt(4, 65), pt(7, -20), pt(12, 0)];
  let now = at(0);
  rec.mode(master.id, 'latch');
  rec.mode(voice.id, 'touch');
  const touch = Symbol();
  rec.begin(() => now);
  now = at(1);
  rec.input(master.id, { pan: -80 });
  rec.input(voice.id, { gain: -6 }, touch);
  now = at(2);
  rec.seek(() => {
    now = at(8);
  });
  assert.equal(commits.length, 0);
  assert.deepEqual(state.writing, { [master.id]: ['pan'], [voice.id]: ['gain'] });
  now = at(9);
  rec.release(touch);
  now = at(10);
  rec.finish();
  assert.equal(commits.length, 1);
  const pan = state.project.tracks.at(-1).mix.curves.pan;
  for (const time of [0, 0.9, 2.1, 3, 6.8, 7, 7.99, 10.1, 11])
    assert.ok(Math.abs(read(pan, time) - read(master.mix.curves.pan, time)) < 1e-9);
  for (const time of [1, 1.999, 8, 8.89, 9.999]) assert.equal(read(pan, time), -80);
  const gain = state.project.tracks.find((t) => t.id === voice.id).mix.curves.gain;
  for (const time of [1.5, 8.5]) assert.equal(read(gain, time), -6);
  for (const time of [3, 7.4, 9.2]) assert.equal(read(gain, time), 0);
});

test('dense punches send only the changed section across a real structured clone, including loop wraps', () => {
  const { take, bus, project, library, get } = setup();
  const base = (bus.mix.curves.pan = Array.from({ length: 50000 }, (_, i) =>
    pt(i / 1000, Math.round(Math.sin(i / 300) * 40)),
  ));
  let plan = sessionPlan(project, library, 48000);
  const buffers = new AudioEditBuffers();
  let received = structuredClone(plan);
  const first = received.channels.find((c) => c.id === bus.id).strip.curves.pan[0];
  const sync = () => {
    const next = sessionPlan(take.view, library, 48000);
    const changes = planChanges(next, plan);
    assert.ok(changes.channels.length <= 1);
    for (const ch of changes.channels) {
      assert.ok((ch.patches?.pan.values.length ?? 0) < 20);
      assert.ok(!ch.strip?.curves?.pan);
    }
    received = mergeChanges(received, structuredClone(changes, { transfer: transferChanges(changes) }), buffers);
    plan = next;
    const lane = received.channels.find((c) => c.id === bus.id).strip.curves.pan;
    assert.deepEqual(lane, get(bus.id, 'pan'));
    if (lane.length > 1) assert.equal(lane[0], first);
  };
  for (let i = 0; i < 3; i++) {
    const touch = Symbol();
    take.input(bus.id, 'touch', at(4 + i * 2), { pan: 80 }, touch);
    sync();
    take.input(bus.id, 'touch', at(4.1 + i * 2), { pan: 0 }, touch);
    sync();
    take.release(at(4.2 + i * 2), touch);
    sync();
  }
  take.input(bus.id, 'latch', at(9.6, 0, 9, 10), { pan: -80 });
  sync();
  take.advance(at(9.05, 1, 9, 10));
  sync();
  take.punchOut(at(9.1, 1, 9, 10));
  sync();
  const result = get(bus.id, 'pan');
  assert.ok(!take.limited);
  assert.equal(result.at(-1), base.at(-1));
  assert.equal(read(result, 9.07), -80);
  assert.equal(read(result, 9.75), -80);
  assert.equal(read(result, 9.4), read(base, 9.4));
  assert.ok(validLane('pan', result, bus));
});

test('an existing negative trim can cross unity mid-drag without changing its earlier ride or its later slope', () => {
  const { voice, take, get } = setup();
  voice.mix.gain = -18;
  const original = (voice.mix.curves.gain = [pt(0, 0), pt(2, -3), pt(5, 10), pt(10, 3)]);
  const token = Symbol();
  for (const [time, gain] of [
    [1, -21],
    [1.5, -10],
    [1.8, 0],
    [2, 10],
  ]) {
    take.input(voice.id, 'touch', at(time), { gain }, token);
    const active = take.view.tracks.find((t) => t.id === voice.id).mix;
    assert.equal(active.gain + read(active.curves.gain, time), gain);
  }
  take.release(at(3), token);
  const lane = get(voice.id, 'gain');
  assert.equal(read(lane, 1.49), -21);
  assert.equal(read(lane, 1.5), -10);
  assert.equal(read(lane, 1.8), 0);
  assert.equal(read(lane, 2.2), 10);
  for (const t of [0, 0.7, 0.99, 3.125, 4, 5, 8, 9.7])
    assert.ok(Math.abs(read(original, t) - 18 - read(lane, t)) < 1e-9);
  assert.ok(validLane('gain', lane, voice));
});

test('a manual edit or track reorder during recording preserves the right channels and never saves held tails', () => {
  const { voice, bus, project, take, get } = setup();
  take.input(voice.id, 'latch', at(1), { pan: -40 });
  const other = { ...bus, mix: { ...bus.mix, gain: -15 } };
  const tracks = [voice, other, ...project.tracks.slice(2)];
  const changed = { ...project, tracks };
  take.rebase(changed);
  assert.equal(get(voice.id, 'pan').length, 1);
  assert.deepEqual(changed.tracks[0].mix.curves.pan, []);
  take.punchOut(at(2.7));
  assert.equal(take.view.tracks[1], other);
  assert.equal(read(get(voice.id, 'pan'), 2.2), -40);
  assert.equal(read(get(voice.id, 'pan'), 3.2), 0);
  take.rebase({ ...changed, tracks: tracks.slice(1) });
  assert.equal(take.view.tracks.length, tracks.length - 1);
  assert.deepEqual(take.writing, {});
});

test('every exposed channel, synth, pad, sampler, MIDI and insert lane can round-trip through recording and session files', async (t) => {
  const { voice, bus, master, synth, aux, project, take, library } = setup();
  synth.midiDevices = {
    recorded: true,
    sequence: starterSequence('pulse'),
    melody: melodyDefault,
    chords: chordDefault,
  };
  const samples = (['glass', 'kit', 'tines'] as const).map((name, i) => {
    const track = newTrack('instrument', 2 + i);
    track.instrument = { ...track.instrument, ...factorySample(name) };
    return track;
  });
  project.tracks.splice(1, 0, ...samples);
  const all = [voice, bus, master, synth, aux, ...samples];
  const unique = new Set<string>();
  for (const track of all) {
    const controls = automationParameters(track, track.mix);
    const values: Record<string, number> = {};
    for (const p of controls) {
      unique.add(p.key);
      values[p.key] = p.value === p.max ? p.min : p.max;
    }
    take.input(track.id, 'latch', at(0.3), values);
    assert.equal(take.writing[track.id].length, controls.length);
  }
  take.punchOut(at(0.9));
  t.diagnostic(unique.size + ' distinct parameter keys');
  for (const track of all) {
    const result = take.view.tracks.find((t) => t.id === track.id);
    for (const p of automationParameters(track, track.mix)) {
      const lane = result.mix.curves[p.key];
      assert.ok(lane?.length, p.key);
      assert.ok(validLane(p.key, lane, result), p.key + ' ' + JSON.stringify(lane));
      assert.ok(
        lane.every((v, i) => !i || v.time > lane[i - 1].time),
        p.key,
      );
    }
  }
  const signal = new AbortController().signal;
  const file = await archive(take.view, library, 'Full rack', signal, () => {});
  const imported = await readArchive(file, signal, () => {});
  assert.deepEqual(
    imported.project.tracks.map((t) => t.mix.curves),
    take.view.tracks.map((t) => t.mix.curves),
  );
});

test('the live overview preserves every column extreme, even after zoom, retracing and replacement of the tip', () => {
  const t = newTrack('audio', 1);
  const p = automationParameters(t, t.mix)[0];
  const s = new AutomationStroke(p, [], 0, -7, 0);
  const kept = [];
  // Alternating steps prevent line thinning. Single-sample peaks must
  // survive at both the coarse overview and sample-level zoom.
  const all = [pt(0, -7)];
  for (let i = 1; i <= 24000; i++) {
    const value = i % 2 === 0 ? -12 - (i % 19) : -10 + (i % 17);
    all.push(pt(i / 100, value));
    s.move(i / 100, value);
    if (i === 8200 || i === 21002) {
      const a = s.trace();
      kept.push({ a, plot: a.plot(0, 240, 5) });
      s.move(i / 100, -42);
      all.at(-1).value = -42;
    }
    if (i % 29 === 0) s.trace().plot(0, 240, 5);
  }
  const trace = s.trace();
  const check = () => {
    const plot = trace.plot(0, 240, 5);
    const bins = new Map();
    for (const point of all) {
      const pixel = Math.floor(point.time * 5);
      const values = bins.get(pixel) ?? [];
      values.push(point.value);
      bins.set(pixel, values);
    }
    assert.ok(plot.length <= bins.size * 4 + 1);
    const visible = new Set(plot.map((pt) => Math.floor(pt.time * 5) + ' ' + pt.value));
    for (const [bin, values] of bins)
      for (const v of [values[0], Math.min(...values), Math.max(...values), values.at(-1)])
        assert.ok(visible.has(bin + ' ' + v), bin + ' lost ' + v);
    return plot;
  };
  const overview = check();
  const zoom = trace.plot(12, 13, 2000);
  assert.deepEqual(
    zoom.filter((p) => p.time >= 12 && p.time < 13),
    all.slice(1200, 1300),
  );
  assert.deepEqual(trace.plot(242, 250, 400), [all.at(-1)]);
  for (const { a, plot } of kept.reverse()) assert.deepEqual(a.plot(0, 240, 5), plot);
  assert.deepEqual(check(), overview);
  const original = trace.plot(0, 240, 5);
  for (let i = 24001; i <= 50200; i++) s.move(i / 100, i % 2 ? -12 : -19);
  assert.ok(s.limited);
  assert.deepEqual(trace.plot(0, 240, 5), original);
});

test('shared clock, pending snapshots, linked ownership, loop carry and one history entry', () => {
  const { master, bus, project, library } = setup();
  const state: AutomationSession & { project: Project; library: Library } = {
    project,
    library,
    rolling: false,
    writing: {},
    modes: {},
  };
  let edits = 0,
    reads = 0,
    updates = 0;
  let position = at(1, 0, 1, 5);
  const rec = new AutomationRecorder(
    () => state,
    (next) => {
      updates++;
      Object.assign(state, next);
    },
    (next, result) => {
      if (result !== state.project) edits++;
      Object.assign(state, next, { project: result });
    },
  );
  rec.setModes(
    new Map([
      [bus.id, 'touch'],
      [master.id, 'touch'],
    ]),
  );
  rec.begin(() => {
    reads++;
    return position;
  });
  const before = { reads, updates };
  const held = Symbol();
  position = at(2, 0, 1, 5);
  const moves = new Map([
    [bus.id, { gain: -6 }],
    [master.id, { gain: -12 }],
  ]);
  const start = rec.perform(moves, held);
  assert.equal(start.time, 2);
  assert.equal(reads, before.reads + 1);
  assert.equal(updates, before.updates + 1);
  const monitor = state.monitor;
  position = at(3, 0, 1, 5);
  const justBus = rec.snapshot(bus.id);
  assert.equal(justBus.project.tracks.at(-1), master);
  const points = justBus.project.tracks[0].mix.curves.gain;
  assert.equal(read(points, 2.4), -6);
  assert.equal(read(points, 3.2), 0);
  assert.equal(rec.snapshot().project.tracks.at(-1).mix.curves.gain[1].time, 2);
  assert.equal(state.monitor, monitor);
  assert.equal(state.project, project);
  assert.equal(rec.owner(bus.id, 'gain'), held);
  position = at(1.5, 1, 1, 5);
  const loop = rec.snapshot();
  assert.equal(loop.position.playbackId, start.playbackId);
  assert.equal(read(loop.project.tracks[0].mix.curves.gain, 1.4), -6);
  assert.equal(read(loop.project.tracks[0].mix.curves.gain, 3.2), -6);
  const local = Symbol();
  rec.input(bus.id, { gain: -16 }, local);
  assert.equal(rec.owner(master.id, 'gain'), undefined);
  assert.equal(rec.owner(bus.id, 'gain'), local);
  rec.release(held);
  assert.deepEqual(state.writing, { [bus.id]: ['gain'] });
  position = at(1.9, 1, 1, 5);
  rec.release(local);
  rec.perform(moves, held);
  position = at(2.2, 1, 1, 5);
  rec.mode(master.id, 'read');
  assert.deepEqual(state.writing, {});
  assert.equal(edits, 0);
  rec.finish();
  assert.equal(edits, 1);
  assert.equal(read(points, 3.2), 0);
  assert.equal(rec.position(), undefined);
  assert.ok(!state.monitor);
});
