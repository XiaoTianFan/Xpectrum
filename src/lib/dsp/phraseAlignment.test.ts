import { test } from 'node:test';
import assert from 'node:assert/strict';
import { correspondingTime, exactSearch, vocalSearch } from '../processors/alignment';
import { findAlignments } from '../processors/phraseAlignment';
import { alignedAudio } from '../processors/alignedPlayback';
import { mapTime } from '../processors/warp';
import { PcmAudio } from './pcm';
import { meterSources } from '../metering/comparison';
import { useAppStore, type AudioHistoryState } from '../../store';

const rate = 16000;
const duration = 4;
const tone = (t: number, frequency: number) => Math.sin(2 * Math.PI * t * frequency);
// A repeatable sequence of syllable-like bursts with changing resonance.
// The take has independent cycles and pitch, without a shared PCM waveform.
function phrase(time = (x: number) => x, pitch = 175, seconds = duration) {
  const x = Float32Array.from({ length: seconds * rate }, (_, i) => {
    const t = i / rate,
      v = time(t);
    if (v < 0 || v >= duration) return 0;
    const j = Math.floor(v * 5);
    const f = [450, 1750, 3000, 840, 570, 2400, 360, 1350, 2650][(j * j + 3 * j + Math.floor(j / 3)) % 9];
    const gain = Math.min(1, (v * 5 - j) * 12) * Math.exp(-(v * 5 - j) * (1.4 + (j % 3)));
    return gain * (0.3 * tone(t, pitch) + 0.12 * tone(t, f + pitch * 0.07) + 0.15 * tone(t, 2 * f));
  });
  return { x, rate };
}

test('different pitches and evolving phrase timing yield a reversible, slope-limited alignment', () => {
  const clock = (t: number) => t - 0.33 + 0.041 * Math.sin((t - 0.33) * Math.PI);
  const [best] = findAlignments(phrase(), phrase(clock, 192, 4.6), vocalSearch);
  assert.ok(best?.map);
  assert.ok(Math.abs(best.seconds - 0.33) < 0.045);
  const match = { reference: 1, offsets: { 1: { seconds: 0, score: 1 }, 2: best } };
  for (let t = 0.5; t < 4.2; t += 0.05) {
    const at = correspondingTime(match, 2, 1, t);
    assert.ok(Math.abs(at - clock(t)) < 0.045, t + ' · ' + at + ' vs ' + clock(t));
    assert.ok(Math.abs(t - correspondingTime(match, 1, 2, at)) < 1e-8);
  }
  for (let i = 1; i < best.map.length; i++) {
    const a = best.map[i - 1],
      b = best.map[i];
    assert.ok(b.x > a.x);
    assert.ok(Math.abs((b.y - a.y) / (b.x - a.x) - 1) <= 0.200001);
  }
});

test('repeated phrases keep distinct choices and respect narrow offset and overlap limits', () => {
  const ref = phrase();
  const x = new Float32Array(rate * 9);
  x.set(ref.x);
  x.set(ref.x, rate * 5);
  const choices = findAlignments(ref, { x, rate }, exactSearch);
  assert.ok(choices.some((c) => Math.abs(c.seconds - 5) < 1 / rate));
  assert.ok(choices.some((c) => !c.seconds));
  assert.ok(choices.every((c) => !c.map));
  const narrow = { ...exactSearch, radius: 0.02, center: -5, fit: 80 };
  const partial = findAlignments({ x, rate }, ref, narrow);
  assert.equal(partial.length, 1);
  assert.equal(partial[0].seconds, -5);
  assert.deepEqual(findAlignments(ref, { x, rate }, narrow), []);
  assert.deepEqual(findAlignments(ref, { x: new Float32Array(rate), rate }, vocalSearch), []);
  assert.deepEqual(findAlignments(ref, ref, { ...exactSearch, center: 2.3, radius: 0.1, overlap: 80 }), []);
});

test('elastic A/B loops and overlay meters share pitch-preserved audio without editing the source', () => {
  const raw = Float32Array.from({ length: 4 * rate }, (_, i) => tone(i / rate, 300));
  const file = () =>
    ({ audioBuffer: PcmAudio.fromChannels([raw], rate), duration: 4, sampleRate: rate }) as AudioHistoryState;
  const a = file(),
    b = file();
  const map = [
    { x: 0, y: 0 },
    { x: 2, y: 2.4 },
    { x: 4, y: 4 },
  ];
  const take = { seconds: 0.12, map, score: 0.8 };
  const match = { reference: 0, offsets: { 0: { seconds: 0, score: 1 }, 1: take } };
  const samples = alignedAudio(b.audioBuffer, take);
  assert.equal(samples.streaming, true);
  const portion = samples.read(0, rate, rate);
  const cycles = portion.filter((v, i) => v >= 0 && portion[i - 1] < 0).length;
  assert.ok(Math.abs(cycles - 300) < 3, String(cycles));
  const s = useAppStore.getState;
  s().openFiles([{ audio: a }, { audio: b }]);
  useAppStore.setState({ alignment: match });
  s().setPlayheadProgress(30);
  s().addSelection({ id: 'loop', type: 'time', startX: 0.25, endX: 0.5, startY: 0, endY: 1 });
  s().toggleLoop();
  const overlay = meterSources(s().recordings, [0, 1], a, match);
  assert.equal(overlay.references[0].audio, samples);
  assert.equal(overlay.references[0].offset, 0.12);
  s().switchRecording(1);
  assert.ok(Math.abs(s().playheadProgress * 0.04 - mapTime(map, 1.32, true)) < 1e-8);
  const loop = s().loopOverride[0];
  assert.ok(Math.abs(mapTime(map, loop.startX * 4) - 1.12) < 1e-8);
  assert.ok(Math.abs(mapTime(map, loop.endX * 4) - 2.12) < 1e-8);
  s().switchRecording(0);
  assert.ok(Math.abs(s().playheadProgress - 30) < 1e-8);
  assert.deepEqual(b.audioBuffer.read(0), raw);
  s().closeAll();
});

test('a shorter vocal excerpt finds the corresponding passage in a longer performance', () => {
  const ref = phrase();
  const excerpt = phrase((t) => 1.34 + t * 1.07, 185, 1.6);
  const [best] = findAlignments(ref, excerpt, vocalSearch);
  assert.ok(best.map && best.passages?.length);
  assert.ok(Math.abs(best.seconds + 1.34) < 0.05);
  assert.ok(Math.abs(best.map.at(-1).y - 1.6 * 1.07) < 0.06);
  assert.ok(best.passages[0].start >= 1.27 && best.passages.at(-1).end < 3.2);
});
