import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PAGE_SIZE, PcmAudio } from '../dsp/pcm';
import { declip } from '../processors/dynamics';
import { toolsFor } from '../processors/model';
import { grabbedRow, guideDb, guideRows, levelGuide, levelLimits, withLevel, peakEdits, waveformY } from './levelOverlay';

const rate = 48000;
const tools = toolsFor(rate);
const full = { startX: 0, endX: 1 };

test('only absolute level thresholds and peak ceilings have horizontal guides', () => {
  assert.equal(levelGuide(tools.declip).db, tools.declip.threshold);
  assert.equal(levelGuide(tools.gate).db, tools.gate.threshold);
  assert.equal(levelGuide(tools.deess).name, 'Band RMS');
  assert.equal(levelGuide(tools.loudness).db, tools.loudness.ceiling);
  assert.equal(levelGuide(tools.loudness).unit, 'dBTP');
  assert.equal(levelGuide(tools.clipper).unit, 'dBFS');
  assert.equal(levelGuide({ ...tools.clipper, truePeak: true }).unit, 'dBTP');
  for (const tool of [tools.denoise, tools.declick, tools.fade, null]) assert.equal(levelGuide(tool), null);
});

test('thresholds match positive and negative sample heights including above-unity headroom', () => {
  for (const range of [1, 1.37, 2]) {
    for (const db of [-18, -6, -2.79, 0]) {
      const [positive, negative] = guideRows(db, range, 260);
      assert.equal(positive, waveformY(10 ** (db / 20), range));
      assert.ok(Math.abs(negative - waveformY(-(10 ** (db / 20)), range)) < 1e-12);
      assert.equal(positive + negative, 1);
    }
  }
  assert.ok(Math.abs(guideRows(20 * Math.log10(0.5), 1, 160)[0] - 0.265) < 1e-12);
  assert.deepEqual(guideRows(-96, 1, 100), [0.5]);
});

test('each highlight starts at the actual changed sample even beside a louder unchanged transient', () => {
  const length = PAGE_SIZE + 913;
  const left = new Float32Array(length),
    right = new Float32Array(length);
  left[17] = 1.6;
  left[20] = 0.65;
  left[PAGE_SIZE - 1] = -0.73;
  right[PAGE_SIZE] = 0.81;
  right[length - 1] = -0.6;
  const a = left.slice(),
    b = right.slice();
  a[20] = 0.96;
  a[PAGE_SIZE - 1] = -1.24;
  b[PAGE_SIZE] = 1.13;
  b[length - 1] = -0.74;
  const dry = PcmAudio.fromChannels([left, right], rate);
  const wet = PcmAudio.fromChannels([a, b], rate);
  for (const [view, width] of [
    [full, 1],
    [full, 16],
    [full, 815],
    [{ startX: 0.94, endX: 1 }, 180],
  ] as const) {
    const edits = [...peakEdits(dry, wet, true, view, width)];
    assert.deepEqual(edits, [...peakEdits(wet, dry, false, view, width)]);
    for (const { x, channel, high, highBase, low, lowBase } of edits) {
      const from = view.startX * length;
      const step = ((view.endX - view.startX) * length) / width;
      const start = Math.floor(from + x * step);
      const end = Math.min(length, Math.floor(from + (x + 1) * step));
      const input = channel ? right : left,
        output = channel ? b : a;
      let top = 0,
        bottom = 0,
        topBase = 0,
        bottomBase = 0;
      for (let i = start; i < end; i++) {
        if (input[i] === output[i]) continue;
        if (output[i] > top) {
          top = output[i];
          topBase = input[i];
        }
        if (output[i] < bottom) {
          bottom = output[i];
          bottomBase = input[i];
        }
      }
      assert.deepEqual([high, highBase, low, lowBase], [top, topBase, bottom, bottomBase]);
    }
  }
  assert.ok([...peakEdits(dry, dry, true, full, 1)].every((p) => !p.high && !p.low));
});

test('real de-clipping joins both ends to the original plateau and exposes the float overs', () => {
  const clipped = Float32Array.from({ length: rate }, (_, i) =>
    Math.max(-1, Math.min(1, 1.3 * Math.sin((2 * Math.PI * 500 * i) / rate))),
  );
  const wet = clipped.slice();
  declip([wet], rate, tools.declip);
  const range = Math.max(...wet);
  for (const p of peakEdits(
    PcmAudio.fromChannels([clipped], rate),
    PcmAudio.fromChannels([wet], rate),
    true,
    full,
    100,
  )) {
    assert.equal(p.highBase, 1);
    assert.equal(p.lowBase, -1);
    assert.ok(p.high > 1 && p.low < -1);
    assert.ok(waveformY(p.high, range) < waveformY(1, range));
    assert.ok(waveformY(p.low, range) > waveformY(-1, range));
  }
});

test('dragging either polarity follows the slider scale, bounds and precision', () => {
  for (const kind of ['declip', 'deess', 'clipper', 'gate', 'loudness'] as const) {
    const { min, max, step } = levelLimits[kind];
    const effect = tools[kind];
    for (const range of [1, 1.42]) {
      for (const db of [max, min, -8, -4.5]) {
        const rows = guideRows(db, range, 600);
        for (const row of rows) {
          const next = guideDb(row, range, kind);
          assert.equal(next, db);
          assert.equal(levelGuide(withLevel(effect, next)).db, db);
        }
      }
      assert.equal(guideDb(0.5, range, kind), min);
      assert.equal(guideDb(-0.1, range, kind), max);
      const above = waveformY(10 ** ((-1 + 0.6 * step) / 20), range);
      assert.equal(guideDb(above, range, kind), -1 + step);
    }
  }
});

test('a value tag covering both lines does not pull a quiet upper guide through the center', () => {
  const height = 119;
  const rows = guideRows(-30, 1, height);
  assert.equal(rows.length, 2);
  assert.ok((rows[1] - rows[0]) * height < 8);
  for (const y of rows) {
    const target = y < 0.5 ? 0.18 : 0.82;
    const end = grabbedRow(rows, y) + (target - y);
    assert.equal(guideDb(end, 1, 'deess'), guideDb(target, 1, 'deess'));
  }
  const merged = guideRows(-60, 1, height);
  assert.equal(grabbedRow(merged, 0.53), 0.5);
  assert.equal(grabbedRow(merged, 0.47), 0.5);
});
