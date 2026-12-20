import { test } from 'node:test';
import assert from 'node:assert/strict';
import { useAppStore, type AudioHistoryState } from '../../store';
import { matchTimeline } from '../processors/matchTimeline';
import { renderMatch } from '../processors/renderMatch';
import { alignedAudio } from '../processors/alignedPlayback';
import { planMatch } from '../loudnessMatch';
import { levelScan } from '../analysis/trackLevel';
import { makeWarp, neutralTime } from '../processors/warp';
import { PcmAudio } from './pcm';

const s = useAppStore.getState;
const noop = () => {};
const signal = new AbortController().signal;
const rate = 16000;
const sound = (gain = 1, seconds = 1, r = rate) => {
  const x = Float32Array.from({ length: r * seconds }, (_, i) => gain * 0.4 * Math.sin(((2 * Math.PI * i) / r) * 440));
  const audioBuffer = PcmAudio.fromChannels([x], r);
  return { audioBuffer, sampleRate: r, duration: audioBuffer.duration, channels: 1 } as AudioHistoryState;
};
const current = () => s().audioHistory[s().currentHistoryIndex];
const setup = (...takes: AudioHistoryState[]) => {
  s().closeAll();
  s().openFiles(takes.map((audio) => ({ audio })));
  return takes.map((a, id) => ({ id, audio: a.audioBuffer }));
};

test('render time alignment retains pre-roll and tails, remaps selections and caches pins with undo/redo', async () => {
  const a = sound(),
    b = sound(1, 1.5),
    c = sound(1, 1, 44100),
    d = sound(1, 3);
  const inputs = setup(a, b, c, d);
  const map = [
    { x: 0, y: 0 },
    { x: 0.5, y: 0.6 },
    { x: 1, y: 1.1 },
    { x: 1.5, y: 1.7 },
  ];
  const match = {
    reference: 0,
    offsets: {
      0: { seconds: 0, score: 1 },
      1: { seconds: 0.25, score: 0.9, map, passages: [{ start: 0.1, end: 0.35 }] },
      2: { seconds: -0.6, score: 1 },
    },
  };
  const time = matchTimeline(inputs, match);
  assert.deepEqual(
    time.lanes.map((l) => l.start),
    [0.25, 0, 0.85],
  );
  assert.equal(time.duration, 1.85);
  assert.deepEqual(time.lanes[1].highlights, [{ start: 0.35, end: 0.6 }]);
  assert.deepEqual(time.lanes[1].pins, [0.6, 1.1]);
  s().setPlayheadProgress(50);
  s().addSelection({ type: 'time', id: 'sel', startX: 0.2, endX: 0.6, startY: 0, endY: 1 });
  useAppStore.setState({ alignment: match });
  await renderMatch({ time }, signal, noop);
  assert.equal(s().alignment, null);
  assert.equal(current().duration, 1.85);
  assert.ok(Math.abs(s().playheadProgress * 0.0185 - 0.75) < 1e-8);
  assert.ok(Math.abs(s().selections[0].startX * 1.85 - 0.45) < 1e-8);
  const mapped = s().selections;
  s().undo();
  assert.equal(s().selections[0].startX, 0.2);
  s().redo();
  assert.equal(s().selections, mapped);
  const padded = current().audioBuffer.read(0);
  assert.ok(padded.slice(0, 4000).every((v) => v === 0));
  assert.deepEqual(padded.slice(4000, 20000), a.audioBuffer.read(0));
  assert.ok(padded.slice(20000).every((v) => v === 0));
  s().switchRecording(1);
  const pcm = alignedAudio(b.audioBuffer, match.offsets[1]).read(0);
  assert.deepEqual(current().audioBuffer.read(0, 0, pcm.length), pcm);
  assert.equal(current().duration, 1.85);
  const anchors = s().trackTools.stretch;
  assert.ok(neutralTime(anchors));
  assert.deepEqual(
    anchors.pins.map((p) => p.x * 1.85),
    [0, 0.6, 1.1, 1.7, 1.85],
  );
  s().undo();
  assert.equal(current(), b);
  s().redo();
  assert.deepEqual(s().trackTools.stretch, anchors);
  s().switchRecording(2);
  assert.equal(current().duration, 1.85);
  assert.deepEqual(current().audioBuffer.read(0, 37485), c.audioBuffer.read(0));
  s().switchRecording(3);
  assert.equal(current(), d);
  assert.equal(s().currentHistoryIndex, 0);
  s().closeAll();
});

test('render level matches actual PCM, clears the linked gain, preserves alignment and supports independent undo', async () => {
  const inputs = setup(sound(1), sound(0.25));
  const sources = inputs.map(({ id, audio }) => {
    const meter = levelScan(rate);
    meter.push([audio.read(0)]);
    return { id, audio, manual: id ? 0 : -3, level: meter.finish() };
  });
  const level = planMatch(sources, 0);
  const alignment = { reference: 0, offsets: { 0: { seconds: 0, score: 1 }, 1: { seconds: 0.35, score: 0.8 } } };
  useAppStore.setState({ volumeDb: -3, loudnessMatch: level, alignment });
  await renderMatch({ level }, signal, noop);
  assert.equal(s().volumeDb, 0);
  assert.equal(s().alignment, alignment);
  assert.equal(s().loudnessMatch, null);
  const ref = current().audioBuffer.read(0);
  assert.ok(Math.abs(ref[9] - inputs[0].audio.read(0)[9] * 10 ** (-3 / 20)) < 1e-7);
  s().undo();
  assert.equal(s().volumeDb, -3);
  assert.equal(current().audioBuffer, inputs[0].audio);
  s().redo();
  assert.equal(s().volumeDb, 0);
  s().switchRecording(1);
  const rendered = current().audioBuffer.read(0);
  assert.ok(Math.abs(20 * Math.log10(rendered[9] / ref[9])) < 0.05);
  s().closeAll();
});

test('cancelled batch never publishes partial edits', async () => {
  const inputs = setup(sound(), sound(1, 1.1));
  const time = matchTimeline(inputs, {
    reference: 0,
    offsets: { 0: { seconds: 0, score: 1 }, 1: { seconds: 0.07, score: 1 } },
  });
  const controller = new AbortController();
  await assert.rejects(
    renderMatch({ time }, controller.signal, (p) => {
      if (p >= 0.5) controller.abort();
    }),
  );
  assert.equal(current().audioBuffer, inputs[0].audio);
  assert.equal(s().recordings[1].parked.currentHistoryIndex, 0);
  assert.equal(s().isProcessing, false);
  s().closeAll();
});

test('manual pins rebase onto the new neutral timeline, including after switching and undo', () => {
  setup(sound(), sound());
  const value = {
    ...s().trackTools.stretch,
    pins: [
      { x: 0, y: 0 },
      { x: 0.35, y: 0.42 },
      { x: 1, y: 1 },
    ],
    percent: 125,
  };
  s().setEffect(value);
  const warp = makeWarp(value, { start: 0, end: rate }, rate, rate);
  s().pushAudioHistory(
    { ...sound(1, 1.25), timeMap: warp, operation: { type: 'stretch', id: 'op', effect: value, createdAt: 0 } },
    { warp },
  );
  s().switchRecording(1);
  s().switchRecording(0);
  assert.ok(neutralTime(s().trackTools.stretch));
  assert.ok(Math.abs(s().trackTools.stretch.pins[1].x - 0.42) < 1e-10);
  s().undo();
  assert.deepEqual(s().trackTools.stretch, value);
  s().redo();
  assert.ok(neutralTime(s().trackTools.stretch));
  s().closeAll();
});
