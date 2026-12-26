import { test } from 'node:test';
import assert from 'node:assert/strict';
import { automationParameters, fraction } from './automation';
import { newTrack, withPoint, type Point } from './model';
import { editCurve, visibleCurve } from './curveEdit';
import { AudioEditBuffers } from './arrayEdit';
import { curvePatch, applyCurvePatch, mergePoints } from './pointOps';
import { nudgePoints, pointMotion, removeSelection, selectedSpan } from './curveSelection';

const track = newTrack('audio', 1);
const parameters = automationParameters(track, track.mix);
const gain = parameters.find((p) => p.key === 'gain');
const scope = { track: track.id, key: 'gain', start: 0.9, end: 3.2 };
const points = [0, -20, -12, 2, -21].map((value, time) => ({ time, value }));
test('group moves preserve relative offsets, stay between neighbours, and reverse to the unmodified source', () => {
  const move = pointMotion(points, scope, gain, 8);
  const up = move(0, 0.6);
  assert.deepEqual(
    up.points.map((p) => p.value),
    [0, -10, -2, 12, -21],
  );
  assert.equal(up.points[0], points[0]);
  assert.equal(up.points[4], points[4]);
  const down = move(-10, -1);
  assert.deepEqual(
    down.points.map((p) => p.value),
    [0, -90, -82, -68, -21],
  );
  assert.ok(down.points[1].time > 1e-6);
  assert.equal(down.points[3].time - down.points[1].time, 2);
  assert.equal(selectedSpan(down.points, down.range).count, 3);
  const right = move(8, 0.03);
  assert.ok(right.points[3].time < 4 - 1e-6);
  assert.deepEqual(removeSelection(right.points, right.range), [points[0], points[4]]);
  assert.equal(move(0, 0).points, points);
  const tiny = nudgePoints(points, scope, gain, 0, 1);
  assert.equal(tiny.points[2].value, -11.9);
  assert.deepEqual(removeSelection(points, { ...scope, start: 2, end: 2 }), [points[0], points[1], ...points.slice(3)]);
  assert.equal(removeSelection(points, { ...scope, start: 2.1, end: 2.5 }), points);
});
test('log EQ and discrete controls move on their own scales, without colliding at a limit', () => {
  const frequency = parameters.find((p) => p.key === 'fx.midHz');
  const range = { ...scope, key: frequency.key };
  const nodes = [250, 500, 1250].map((value, i) => ({ time: i + 1, value }));
  const up = pointMotion(nodes, range, frequency)(0, fraction(frequency, 500) - fraction(frequency, 250));
  assert.deepEqual(
    up.points.map((p) => p.value),
    [500, 1000, 2500],
  );
  const mute = parameters.find((p) => p.key === 'mute');
  const events = [
    { time: 1, value: 0 },
    { time: 2, value: 1 },
  ];
  assert.equal(pointMotion(events, scope, mute)(0, 1).points, events);
  assert.equal(nudgePoints(events, { ...scope, start: 1, end: 1 }, mute, 0, 1).points[0].value, 1);
});
test('dense display keeps subpixel peaks and selection acts on underlying points even without visible handles', () => {
  const lane = Array.from({ length: 50000 }, (_, i) => ({ time: i * 0.001, value: 0 }));
  lane[4821].value = 12;
  lane[4822].value = -90;
  const visible = visibleCurve(lane, 0, 50, 10);
  assert.ok(visible.plot.includes(lane[4821]) && visible.plot.includes(lane[4822]));
  assert.ok(visible.plot.length < 2010 && visible.handles.length < 60);
  const range = { ...scope, start: 4, end: 5 };
  assert.equal(selectedSpan(lane, range).count, 1001);
  const next = removeSelection(lane, range);
  assert.equal(next.length, 48999);
  assert.equal(next[4000], lane[5001]);
});
test('sparse and packed edits round trip through structured clone including skipped revisions and undo', () => {
  const original: Point[] = Array.from({ length: 2048 }, (_, k) => ({ time: k * 0.02, value: (k % 10) - 5 }));
  const moved = withPoint(original, { time: 3.001, value: -9 }, 149);
  const alternate = withPoint(original, { time: 2.8, value: 4 }, 149);
  const large = pointMotion(original, { ...scope, start: 0.8, end: 32 }, gain)(0, 0.06).points;
  const erased = removeSelection(large, { ...scope, start: 7, end: 24 });
  const sequence = [original, moved, alternate, original, large, erased, large, original];
  let receiver = structuredClone(original);
  for (let i = 1; i < sequence.length; i++) {
    const delta = curvePatch(sequence[i - 1], sequence[i]);
    if (i === 4) assert.ok(delta.values instanceof Float64Array);
    const next = applyCurvePatch(receiver, structuredClone(delta));
    assert.deepEqual(receiver, sequence[i - 1]);
    assert.deepEqual(next, sequence[i]);
    receiver = next;
  }
  let seed = 229,
    points = original;
  const rand = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
  for (let i = 0; i < 130; i++) {
    const prev = points;
    for (let k = 0; k <= i % 4; k++) {
      const start = { time: rand() * 40, value: rand() * 40 - 30 };
      const to = { time: start.time + rand() * 0.8, value: rand() * 12 };
      const mode = (['point', 'line', 'pencil', 'erase'] as const)[i % 4];
      const index = Math.floor(rand() * points.length);
      points = editCurve(points, [], mode, index, start, to, 0.001);
    }
    const next = applyCurvePatch(receiver, structuredClone(curvePatch(prev, points)));
    assert.deepEqual(next, points);
    assert.ok(next.every((v, i) => i === 0 || next[i - 1].time < v.time));
    receiver = next;
  }
});

test('audio-thread double buffering isolates shared originals through successive edits, broad moves and resize', () => {
  const pool = new AudioEditBuffers();
  const shared = Array.from({ length: 5000 }, (_, k) => ({ time: k * 0.001, value: (k % 11) - 7 }));
  const original = structuredClone(shared);
  const lanes = [shared, shared],
    actual = [shared, shared];
  for (let i = 0; i < 75; i++) {
    const l = i % 2;
    const a = lanes[l],
      index = (i * 71) % a.length;
    const b =
      i % 13 === 4
        ? removeSelection(a, { ...scope, start: i * 0.01, end: i * 0.01 + 0.04 })
        : i % 7 === 3
          ? pointMotion(a, scope, gain)(0, 0.004).points
          : withPoint(a, { ...a[index], value: -i }, index);
    const previous = actual[l];
    actual[l] = applyCurvePatch(previous, structuredClone(curvePatch(a, b)), pool);
    assert.deepEqual(previous, a);
    lanes[l] = b;
    assert.deepEqual(actual, lanes);
  }
  assert.deepEqual(shared, original);
});

test('agent strokes merge exact timestamps and preserve untouched points, including very close neighbours', () => {
  const lane = Array.from({ length: 50000 }, (_, i) => ({ time: i * 0.5, value: 1 }));
  const write = (...times: number[]) => times.map((time) => ({ time, value: 2 }));
  const edits = write(400, 400.5, 401);
  const stroke = mergePoints(lane, edits);
  assert.deepEqual(curvePatch(lane, stroke), { start: 800, tail: lane.length - 803, values: edits });
  assert.equal(lane[800].value, 1);
  assert.equal(stroke[803], lane[803]);
  for (const times of [[], [0], [0, 0.0000001], [4.1, 4.2], [3, 3.25, 4, 7.9, 8], [0, 45, 64, 67], [68, 85]]) {
    for (const base of [[], lane.slice(0, 129)]) {
      const changes = write(...times);
      const byTime = new Map([...base, ...changes].map((pt) => [pt.time, pt]));
      const expected = Array.from(byTime.values()).sort((a, b) => a.time - b.time);
      const actual = mergePoints(base, changes);
      assert.deepEqual(actual, expected);
      assert.deepEqual(applyCurvePatch(base, curvePatch(base, actual)), expected);
      assert.deepEqual(applyCurvePatch(actual, curvePatch(actual, base)), base);
    }
  }
});
