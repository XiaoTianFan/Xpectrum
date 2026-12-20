import { flat, neutralTime } from '../processors/warp';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { useAppStore, type AudioHistoryState } from '../../store';
import { PcmAudio } from './pcm';
import {
  beginTimeEdit,
  cancelTimeEdit,
  commitTimeEdit,
  deletePoint,
  moveTimeEdit,
  resetTimeline,
  setStretchMode,
  useTimeline,
} from '../../components/processors/TimeLayer';

const state = useAppStore.getState;
function open(tool: 'pitch' | 'stretch') {
  resetTimeline();
  const audioBuffer = PcmAudio.fromChannels([new Float32Array(48000)], 48000);
  state().loadAudioDocument({ audioBuffer, duration: 1, sampleRate: 48000 } as AudioHistoryState);
  state().setProcessorPanel(tool);
}
test('automation uses the visible time window and a pinch cancels the entire edit', () => {
  open('pitch');
  const initial = state().trackTools.pitch;
  state().setSpectrogramView({ startX: 0.25, endX: 0.75 });
  state().setMonitor({
    kind: 'rendered',
    effect: initial,
    buffer: state().audioHistory[0].audioBuffer,
    peak: 0,
    listen: true,
  });
  assert.equal(beginTimeEdit({ x: 0.5, y: 0.29 }, 800, 500), true);
  moveTimeEdit({ x: 0.6, y: 0.5 });
  cancelTimeEdit();
  commitTimeEdit();
  assert.equal(state().trackTools.pitch, initial);
  assert.equal(state().monitor.kind, 'rendered');
  beginTimeEdit({ x: 0.5, y: 0.29 }, 800, 500);
  commitTimeEdit();
  assert.deepEqual(state().trackTools.pitch.line[1], { x: 0.5, y: 6 });
  // Keep the last playable version while the new revision primes. Its
  // identity must never match the edit newly committed for Apply.
  const previous = state().monitor;
  assert.ok(previous?.kind === 'rendered' && previous.listen && previous.effect === initial);
  assert.notEqual(previous.effect, state().trackTools.pitch);
  beginTimeEdit({ x: 0.5, y: 0.29 }, 800, 500);
  moveTimeEdit({ x: 0.75, y: 0.71 });
  commitTimeEdit();
  assert.deepEqual(state().trackTools.pitch.line[1], { x: 0.625, y: -6 });
  deletePoint();
  assert.deepEqual(state().trackTools.pitch.line, initial.line);
  assert.equal(beginTimeEdit({ x: 0.3, y: 0.99 }, 800, 500), false);
});

test('freehand strokes replace only the traversed region and stay sorted in either direction', () => {
  open('pitch');
  useTimeline.setState({ draw: true });
  beginTimeEdit({ x: 0.1, y: 0.1 }, 500, 400);
  for (let i = 11; i < 90; i++) moveTimeEdit({ x: i / 100, y: 0.5 + 0.3 * Math.sin(i / 8) });
  commitTimeEdit();
  const before = state().trackTools.pitch.line;
  assert.ok(before.length > 65);
  beginTimeEdit({ x: 0.8, y: 0.5 }, 500, 400);
  moveTimeEdit({ x: 0.55, y: 0.29 });
  moveTimeEdit({ x: 0.3, y: 0.71 });
  commitTimeEdit();
  const after = state().trackTools.pitch.line;
  assert.deepEqual(
    after.filter((p) => p.x < 0.3 || p.x > 0.8),
    before.filter((p) => p.x < 0.3 || p.x > 0.8),
  );
  assert.ok(after.every((q, i) => !i || q.x > after[i - 1].x));
  assert.ok(after.some((p) => p.x === 0.55 && p.y === 6));
});

test('pin destinations span the whole track regardless of selection and cannot cross their neighbors', () => {
  open('stretch');
  state().addSelection({ type: 'time', id: 'select', startX: 0.25, endX: 0.75, startY: 0, endY: 1 });
  assert.equal(beginTimeEdit({ x: 0.1, y: 0.5 }, 800, 500), true);
  cancelTimeEdit();
  beginTimeEdit({ x: 0.5, y: 0.5 }, 800, 500);
  moveTimeEdit({ x: 0.625, y: 0.7 });
  commitTimeEdit();
  assert.deepEqual(state().trackTools.stretch.pins[1], { x: 0.5, y: 0.625 });
  beginTimeEdit({ x: 0.375, y: 0.2 }, 800, 500);
  moveTimeEdit({ x: 0.74, y: 0.2 });
  commitTimeEdit();
  const pins = state().trackTools.stretch.pins;
  assert.equal(pins.length, 4);
  assert.ok(pins[1].y < pins[2].y);
  assert.equal(state().selections[0].id, 'select');
  state().closeAll();
});

test('curve edits use the output timeline and survive switching between pins, points and freehand', () => {
  open('stretch');
  beginTimeEdit({ x: 0.5, y: 0.3 }, 800, 400);
  moveTimeEdit({ x: 0.7, y: 0.3 });
  commitTimeEdit();
  const interval = state().trackTools.stretch;
  setStretchMode(interval, 'curve');
  const stretch = () => state().trackTools.stretch;
  assert.deepEqual(stretch().curve, flat());
  assert.ok(neutralTime(stretch()));
  state().setSpectrogramView({ startX: 0.25, endX: 0.75 });
  beginTimeEdit({ x: 0.4, y: 0.08 }, 800, 400);
  commitTimeEdit();
  assert.deepEqual(stretch().curve[1], { x: 0.45, y: 1 });
  assert.ok(!neutralTime(stretch()));
  beginTimeEdit({ x: 0.4, y: 0.08 }, 800, 400);
  moveTimeEdit({ x: 0.6, y: 0.92 });
  commitTimeEdit();
  assert.deepEqual(stretch().curve[1], { x: 0.55, y: -1 });
  deletePoint();
  assert.deepEqual(stretch().curve, flat());
  useTimeline.setState({ draw: true });
  beginTimeEdit({ x: 0.8, y: 0.8 }, 800, 400);
  moveTimeEdit({ x: 0.5, y: 0.5 });
  moveTimeEdit({ x: 0.2, y: 0.2 });
  commitTimeEdit();
  const curve = stretch().curve;
  assert.equal(curve.length, 5);
  assert.ok(curve[1].y > 0 && curve[3].y < 0);
  beginTimeEdit({ x: 0.1, y: 0.6 }, 800, 400);
  moveTimeEdit({ x: 0.9, y: 0.3 });
  cancelTimeEdit();
  assert.equal(stretch().curve, curve);
  setStretchMode(stretch(), 'interval');
  assert.deepEqual(stretch().pins, interval.pins);
  assert.equal(useTimeline.getState().selected, 0);
  setStretchMode(stretch(), 'curve');
  assert.deepEqual(stretch().curve, curve);
  state().closeAll();
});
