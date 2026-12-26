import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PcmAudio } from '../dsp/pcm';
import { changeTrack, newClip, newTrack, newProject, removeTrack, type Library, type Point } from './model';
import { automationParameters, fraction, parameterAt, validLane, withLane, curveValue } from './automation';
import { editCurve, visibleCurve } from './curveEdit';
import { buildPlan, mergeChanges, planChanges, revisionOf } from './graph';
import { Mixer } from './render';
import { archive, readArchive } from './project';
const rate = 48000;
const unit = -20 * Math.log10(2);
function example() {
  const project = newProject();
  const [voice, other] = [1, 2].map((n) => newTrack('audio', n));
  const bus = newTrack('bus', 1),
    aux = newTrack('aux', 1);
  const master = project.tracks[0];
  project.tracks.unshift(voice, other, bus, aux);
  project.clips.push(newClip(voice.id, 1), newClip(other.id, 2));
  const bank = new Map([
    [1, [new Float32Array(rate).fill(0.5), new Float32Array(rate).fill(0.25)]],
    [2, [new Float32Array(rate).fill(-0.125)]],
  ]);
  const library: Library = new Map(
    Array.from(bank, ([id, planes]) => [
      id,
      { id, name: 'clip', version: 'v1', color: '#0011aa', buffer: PcmAudio.fromChannels(planes, rate) },
    ]),
  );
  voice.output = bus.id;
  const graph = () => buildPlan(project, library, rate);
  const read = (start = 0, block = 128, total = 2048) => {
    const mixer = new Mixer(graph(), bank, block);
    const out = [new Float64Array(total), new Float64Array(total)];
    for (let offset = 0; offset < total; offset += block) {
      const n = Math.min(total - offset, block);
      mixer.process(start + offset, n);
      out[0].set(mixer.master.left.subarray(0, n), offset);
      out[1].set(mixer.master.right.subarray(0, n), offset);
    }
    return out;
  };
  return { voice, other, bus, aux, master, project, library, read, graph };
}
const at = (frame: number, value: number) => ({ time: frame / rate, value });
const near = (v: number, expected: number, eps = 1e-7) =>
  assert.ok(Math.abs(v - expected) < eps, v + ' vs ' + expected);

test('the same control ranges drive the picker, plot and session reader, including discrete synth and EQ selectors', async () => {
  const p = newProject();
  const keys = newTrack('instrument', 1),
    returnTrack = newTrack('aux', 1);
  keys.sends = [{ to: returnTrack.id, pre: false, gain: unit }];
  keys.channels = 1;
  p.tracks.unshift(keys, returnTrack);
  for (const t of p.tracks) {
    const parameters = automationParameters(t, t.mix, p.tracks);
    assert.equal(new Set(parameters.map((p) => p.key)).size, parameters.length);
    assert.ok(parameters.length > 35);
    for (const param of parameters) {
      const { key, min, max } = param;
      const curve = [at(0, min), at(1920, max)];
      assert.ok(validLane(key, curve, t), key);
      assert.ok(!validLane(key, [at(0, max + 1)], t), key);
      if (param.choices || param.toggle || param.discrete) assert.ok(!validLane(key, [at(0, max - 0.5)], t), key);
      near(parameterAt(param, fraction(param, min)), min);
      near(parameterAt(param, fraction(param, max)), max);
      t.mix.curves[key] = curve;
    }
  }
  assert.ok(keys.mix.curves['synth.a']);
  const cancel = new AbortController().signal;
  const data = await archive(p, new Map(), 'Automated', cancel, () => {});
  const restored = await readArchive(data, cancel, () => {});
  assert.deepEqual(restored.project.tracks[0].mix.curves, keys.mix.curves);
  const after = removeTrack(p, returnTrack.id);
  assert.ok(!Object.keys(after.tracks[0].mix.curves).some((k) => k.startsWith('send.')));
});

test('mono folds at unity before panning; automated mute and polarity have bounded transitions on seek', () => {
  const { voice, other, read } = example();
  other.mute = true;
  voice.channels = 1;
  voice.mix.curves.invert = [at(0, 0), at(250, 1), at(900, 0)];
  voice.mix.curves.mute = [at(0, 0), at(500, 1), at(745, 0)];
  const [left, right] = read();
  assert.deepEqual(left, right);
  near(left[20], 0.375);
  near(left[448], -0.375);
  near(left[652], 0);
  near(left[1300], 0.375);
  for (let k = 1; k < left.length; k++) assert.ok(Math.abs(left[k] - left[k - 1]) < 0.01);
  assert.deepEqual(read(279, 17, 1000)[0], left.slice(279, 1279));
  voice.mix.pan = 100;
  near(read()[0][0], 0);
});

test('solo follows a nested bus or return without passing other tracks or a parallel dry send', () => {
  const { voice, bus, aux, read } = example();
  voice.sends = [{ to: aux.id, pre: true, gain: unit }];
  bus.mix.curves.solo = [at(0, 0), at(250, 1), at(800, 0)];
  aux.mix.curves.solo = [at(0, 0), at(1050, 1), at(1700, 0)];
  const [all] = read();
  near(all[100], 0.625);
  near(all[490], 0.5);
  near(all[910], 0.625);
  near(all[1480], 0.25);
  near(all[1840], 0.625);
  for (let i = 1; i < all.length; i++) assert.ok(Math.abs(all[i] - all[i - 1]) < 0.02);
  assert.deepEqual(read(0, 333)[0], all);
  assert.deepEqual(read(1071, 63, 500)[0], all.slice(1071, 1571));
});

test('send level and pre/post are independent of the fader and select the same signal at every render size', () => {
  const { voice, other, bus, aux, read } = example();
  bus.mute = true;
  other.mute = true;
  voice.mix.gain = unit;
  voice.sends = [{ to: aux.id, pre: false, gain: -90 }];
  voice.mix.curves['send.' + aux.id + '.pre'] = [at(0, 1), at(450, 0), at(1300, 1)];
  voice.mix.curves['send.' + aux.id + '.gain'] = [at(0, unit), at(650, unit), at(850, 0)];
  const [all] = read();
  near(all[150], 0.25);
  near(all[620], 0.125);
  near(all[920], 0.25);
  near(all[1580], 0.5);
  for (let k = 1; k < all.length; k++) assert.ok(Math.abs(all[k] - all[k - 1]) < 0.005);
  assert.deepEqual(read(0, 531)[0], all);
  assert.deepEqual(read(490, 119, 1300)[0], all.slice(490, 1790));
});

test('sparse changes remove automation, swap instruments and keep cached audio and large note lists off the control path', () => {
  const { project, library } = example();
  const instrument = newTrack('instrument', 1);
  instrument.instrument.notes = Array.from({ length: 1500 }, (_, i) => ({
    id: crypto.randomUUID(),
    pitch: 60,
    start: i * 0.02,
    duration: 0.1,
    velocity: 100,
  }));
  instrument.mix.curves['synth.volume'] = [at(0, -15), at(900, -9)];
  project.tracks.unshift(instrument);
  const previous = buildPlan(project, library, rate);
  const updated = changeTrack(project, instrument.id, {
    channels: 1,
    instrument: { ...instrument.instrument, patch: { ...instrument.instrument.patch, attack: 50 } },
    mix: { ...instrument.mix, curves: { gain: [], pan: [], solo: [at(0, 0), at(500, 1)] } },
  });
  const plan = buildPlan(updated, library, rate);
  const delta = structuredClone(planChanges(plan, previous));
  assert.ok(JSON.stringify(delta).length < 3500);
  assert.deepEqual(mergeChanges(previous, delta), plan);
  assert.deepEqual(mergeChanges(plan, structuredClone(planChanges(previous, plan))), previous);
  assert.notEqual(revisionOf(plan, library, instrument.id), revisionOf(previous, library, instrument.id));
});

test('line, pencil and eraser edit only the swept area, moves replace the original and drawing stays sorted', () => {
  const points = [at(0, 0), at(100, 1), at(180, 3), at(500, 8)];
  const start = at(80, 1),
    end = at(300, 2);
  const line = editCurve(points, [], 'line', -1, start, end, 1 / rate);
  assert.deepEqual(line, [points[0], start, end, points[3]]);
  const path: Point[] = [];
  let drawn = editCurve(points, path, 'pencil', -1, start, start, 1 / rate);
  drawn = editCurve(drawn, path, 'pencil', -1, start, end, 1 / rate);
  drawn = editCurve(drawn, path, 'pencil', -1, start, at(140, 5), 1 / rate);
  assert.deepEqual(drawn, [points[0], start, at(140, 5), end, points[3]]);
  assert.deepEqual(editCurve(drawn, [], 'erase', -1, start, end, 1 / rate), [points[0], points[3]]);
  assert.deepEqual(editCurve(points, [], 'point', 2, start, end, 1 / rate), [points[0], points[1], end, points[3]]);
  const visible = visibleCurve(
    Array.from({ length: 50000 }, (_, i) => at(i, i)),
    2000 / rate,
    3000 / rate,
    rate,
  );
  assert.ok(visible.handles.length <= 113 && visible.plot.length <= 1003);
});

test('pre-fader sends keep the same signal when a static polarity value becomes an automation lane', () => {
  const { voice, other, aux, read } = example();
  other.mute = true;
  voice.sends = [{ to: aux.id, pre: true, gain: 0 }];
  voice.mix.invert = true;
  const dry = read();
  near(dry[0][100], 0);
  voice.mix.curves.invert = [at(0, 1)];
  assert.deepEqual(read(), dry);
  voice.mix.curves.invert = [at(0, 1), at(500, 0)];
  const [output] = read();
  near(output[20], 0);
  near(output[900], 1);
  assert.deepEqual(read(512, 97, 512)[0], output.slice(512, 1024));
});

test('a suspended curve is inert, round-trips separately, can resume exactly and follows send removal', async () => {
  const { voice, other, aux, graph, read } = example();
  other.mute = true;
  voice.sends = [{ to: aux.id, pre: false, gain: -90 }];
  const send = 'send.' + aux.id + '.gain';
  const points = [at(0, -18), at(300, unit)];
  const baseline = read();
  voice.mix = withLane(voice.mix, 'gain', points);
  const active = read();
  assert.notDeepEqual(active, baseline);
  voice.mix = withLane(voice.mix, 'gain', points, true);
  voice.mix = withLane(voice.mix, send, points, true);
  assert.deepEqual(read(), baseline);
  assert.equal(graph().channels.find((c) => c.id === voice.id).strip.bypassed, undefined);
  const p = newProject();
  p.tracks.unshift(voice, aux);
  voice.output = p.tracks.at(-1).id;
  const signal = new AbortController().signal;
  const data = await archive(p, new Map(), 'Suspended', signal, () => {});
  const { project } = await readArchive(data, signal, () => {});
  const strip = project.tracks[0].mix;
  assert.deepEqual(strip.bypassed, { gain: points, [send]: points });
  assert.deepEqual(strip.curves.gain, []);
  const restored = withLane(strip, 'gain', strip.bypassed.gain);
  assert.deepEqual(restored.curves.gain, points);
  assert.deepEqual(withLane(restored, send, []).bypassed, undefined);
  assert.deepEqual(removeTrack(project, aux.id).tracks[0].mix.bypassed, { gain: points });
  const params = automationParameters(voice, strip);
  assert.equal(
    curveValue(
      params.find((p) => p.key === 'mute'),
      [at(0, 0), at(100, 1)],
      90 / rate,
    ),
    0,
  );
  near(curveValue(params[0], points, 150 / rate), (-18 + unit) / 2);
});

test('dense lane pages retain pixel extrema, neighbours and handles across changes, zoom and undo', () => {
  const data = Array.from({ length: 25000 }, (_, i) =>
    at(i * 40 + ((i * 11) % 9), Math.cos(i * 1.47) + 5 * (i % 109 === 0 ? -1 : i % 119 === 0 ? 1 : 0)),
  );
  let points = data;
  const check = (a: Point[], first: number, last: number, scale: number) => {
    const { plot, handles } = visibleCurve(a, first, last, scale);
    const bins = new Map<number, Point[]>();
    let before = 0,
      after = a.length;
    for (let i = 0; i < a.length; i++) {
      if (a[i].time < first) before = i;
      if (a[i].time >= last) {
        after = i + 1;
        break;
      }
    }
    for (const p of a.slice(before, after)) {
      const col = Math.floor(p.time * scale);
      if (!bins.has(col)) bins.set(col, []);
      bins.get(col).push(p);
    }
    const expected: Point[] = [];
    for (const group of bins.values()) {
      const choices = new Set([
        group[0],
        group.at(-1),
        group.reduce((a, b) => (a.value <= b.value ? a : b)),
        group.reduce((a, b) => (a.value >= b.value ? a : b)),
      ]);
      expected.push(...group.filter((p) => choices.has(p)));
    }
    assert.deepEqual(plot, expected);
    assert.ok(
      handles.every(
        (v, i) =>
          a[v].time >= first && a[v].time <= last && (!i || (a[v].time - a[handles[i - 1]].time) * scale > 8.9999),
      ),
    );
    const buttons: number[] = [];
    let next = first;
    for (let i = 0; i < a.length && a[i].time <= last; i++) {
      if (a[i].time >= next) {
        buttons.push(i);
        next = a[i].time + 9 / scale;
      }
    }
    assert.deepEqual(handles, buttons);
    handles.push(-1);
    assert.deepEqual(visibleCurve(a, first, last, scale).handles, buttons);
    if (plot.length) plot.pop();
    assert.deepEqual(visibleCurve(a, first, last, scale, false).plot, expected);
  };
  check(points, 0.018, 13, 60);
  const index = visibleCurve(points, 0.018, 13, 60).handles[5];
  const handle = points[index];
  const changed = editCurve(points, [], 'point', index, handle, { ...handle, value: 12 }, 0.001);
  check(changed, 0.018, 13, 60);
  // The start of a following group of handles changes with its time.
  const moved = editCurve(
    changed,
    [],
    'point',
    index,
    changed[index],
    { ...handle, time: handle.time + 0.0007 },
    0.001,
  );
  check(moved, 0.018, 13, 60);
  for (let i = 0; i < 10; i++) {
    const k = 5000 + 400 * i;
    const p = points[k];
    points = editCurve(points, [], 'point', k, p, { time: p.time + 0.0001, value: 25 - i }, 0.001);
    check(points, i * 0.01, 13 + i * 0.05, 60);
  }
  check(points, 0.5, 11, 93.73);
  check(data, 0.1, 11, 60);
  check(editCurve(data, [], 'erase', -1, data[600], data[4000], 0.0001), 0, 14, 60);
});
