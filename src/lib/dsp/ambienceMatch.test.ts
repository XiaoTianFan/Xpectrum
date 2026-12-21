import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PcmAudio } from './pcm';
import { useAppStore } from '../../store';
import { processAudioToSpectrogram } from '../audioEngine';
import { applyEffect } from '../processors/render';
import { defaultMatch, matchMix, roomInput, sourceTimes } from '../processors/ambienceMatch';
import { learnTexture } from '../processors/roomTexture';

const signal = new AbortController().signal;
const job = { signal, update: () => {} };
const blank = (rate: number, n = 2) =>
  PcmAudio.fromChannels(
    Array.from({ length: n }, () => new Float32Array(3 * rate + 29)),
    rate,
  );
function noise(seed = 129) {
  return () => (seed = (Math.imul(seed, 1664525) + 1013904223) | 0) / 2147483648;
}
const rms = (x: Float32Array) => Math.sqrt(x.reduce((s, v) => s + v * v, 0) / x.length);
const correlation = (x: Float32Array, y: Float32Array) =>
  x.reduce((s, v, i) => s + v * y[i], 0) / (x.length * rms(x) * rms(y));
const db = (x: number) => 20 * Math.log10(x);
function tone(x: Float32Array, rate: number, hz: number) {
  let a = 0,
    b = 0;
  for (let j = 0; j < x.length; j++) {
    a += x[j] * Math.cos((j * hz * 2 * Math.PI) / rate);
    b += x[j] * Math.sin((j * hz * 2 * Math.PI) / rate);
  }
  return (Math.hypot(a, b) * 2) / x.length;
}
const input = (src: PcmAudio, target: PcmAudio, limit = -30) =>
  roomInput(src, [{ start: 0, end: src.length }], limit, target, signal);

test('steady ambience reproduces level, cross-channel correlation and a fractional-bin hum at a different rate', async () => {
  const r = 44100,
    rand = noise();
  const h = (i: number, a: number) => 0.009 * Math.sin((2 * Math.PI * 60 * i) / r + a) + 0.003 * rand();
  const x = Float32Array.from({ length: 2 * r }, (_, j) => h(j, 0));
  const y = x.map((_, j) => h(j, 0.9));
  const src = PcmAudio.fromChannels([x, y], r);
  const dest = blank(48000);
  const bed = learnTexture(await input(src, dest));
  const m = matchMix(dest, bed, defaultMatch).preview();
  const a = m.read(0),
    b = m.read(1);
  assert.ok(Math.abs(db(rms(a) / rms(x))) < 0.25);
  assert.ok(Math.abs(correlation(a, b) - correlation(x, y)) < 0.03);
  assert.ok(Math.abs(bed.tones[0].hz - 60) < 0.03);
  assert.ok(Math.abs(tone(a, 48000, 60) - 0.009) < 0.0004);
  assert.deepEqual(m.read(1, 15114, 4407), b.slice(15114, 19521));
  assert.deepEqual(src.read(0), x);
});

test('linked background preserves stereo width, polarity and level without copying individual source events', async () => {
  const rand = noise();
  const r = 16000,
    x = Float32Array.from({ length: 3 * r + 29 }, () => rand() * 0.014);
  const dest = blank(r);
  for (const ratio of [-1, 0, 0.5]) {
    const source = PcmAudio.fromChannels([x, x.map((v) => v * ratio)], r);
    const m = matchMix(dest, learnTexture(await input(source, dest)), defaultMatch).preview();
    const a = m.read(0),
      b = m.read(1);
    assert.ok(Math.abs(db(rms(a) / rms(x))) < 0.3);
    assert.ok(Math.abs(correlation(a, x)) < 0.035);
    assert.ok(rms(a.map((v, i) => v * ratio - b[i])) < 1e-7);
  }
});

test('learning excludes loud foreground, refuses silence and does not fold high frequencies into a low-rate target', async () => {
  const r = 48000,
    rand = noise(),
    dest = blank(16000, 1);
  const src = PcmAudio.fromChannels(
    [
      Float32Array.from({ length: 2 * r }, (_, j) =>
        j < r
          ? 0.5 * Math.sin((2 * Math.PI * 700 * j) / r)
          : 0.001 * rand() + 0.02 * Math.sin((2 * Math.PI * 12000 * j) / r),
      ),
    ],
    r,
  );
  const bed = learnTexture(await input(src, dest));
  const x = matchMix(dest, bed, defaultMatch).preview().read(0);
  assert.ok(rms(x) < 0.00065 && rms(x) > 0.00022);
  assert.ok(tone(x, 16000, 4000) < 0.000025);
  assert.ok(tone(x, 16000, 700) < 0.000025);
  assert.ok(bed.seconds <= 1);
  await assert.rejects(input(blank(16000), dest), /No usable background/);
  await assert.rejects(input(src, dest, -60), /No usable background/);
  await assert.rejects(roomInput(src, [{ start: 0, end: 135 }], 0, dest, signal), /at least/);
  await assert.rejects(roomInput(src, [{ start: 0, end: r }], 0, dest, AbortSignal.abort()), { name: 'AbortError' });
});

test('dynamic mode follows room movement, reorders textures and permits reproducible variations', async () => {
  const r = 16000,
    rand = noise(),
    dest = blank(r, 1);
  const src = PcmAudio.fromChannels(
    [Float32Array.from({ length: 2 * r }, (_, j) => rand() * (0.012 + 0.009 * Math.sin((2 * Math.PI * 0.9 * j) / r)))],
    r,
  );
  const bed = learnTexture(await input(src, dest));
  const settings = { ...defaultMatch, mode: 'dynamic' as const, movement: 100, randomness: 0 };
  const fixed = matchMix(dest, bed, defaultMatch).preview().read(0);
  const dynamic = matchMix(dest, bed, settings).preview().read(0);
  const shuffled = matchMix(dest, bed, { ...settings, randomness: 100 })
    .preview()
    .read(0);
  const newTake = matchMix(dest, bed, { ...settings, seed: 3 })
    .preview()
    .read(0);
  const range = (x: Float32Array) => {
    const values = Array.from({ length: 30 }, (_, i) => db(rms(x.subarray(i * 1600, (i + 1) * 1600))));
    return Math.max(...values) - Math.min(...values);
  };
  assert.ok(range(fixed) < 2);
  assert.ok(range(dynamic) > 9);
  assert.ok(Math.abs(correlation(dynamic, shuffled)) < 0.35);
  assert.ok(Math.abs(correlation(dynamic, newTake)) < 0.1);
  assert.deepEqual(
    matchMix(dest, bed, { ...settings, movement: 0 })
      .preview()
      .read(0),
    fixed,
  );
  assert.deepEqual(matchMix(dest, bed, settings).preview().read(0), dynamic);
});

test('a shared tool stays open across A/B/C. Only the destination gets a reversible, preview-identical audio edit', async () => {
  const app = useAppStore.getState;
  const rate = 16000,
    rand = noise(),
    samples = Float32Array.from(
      { length: 4 * rate },
      (_, j) => 0.01 * rand() + 0.01 * Math.sin((2 * Math.PI * (j < 2 * rate ? 100 : 1000) * j) / rate),
    );
  const src = PcmAudio.fromChannels([samples], rate);
  const dest = PcmAudio.fromChannels(
    [samples.map((v, i) => Math.sin(i * 0.22) * 0.3), samples.map((v, i) => Math.sin(i * 0.34) * 0.5)],
    rate,
  );
  const a = { ...(await processAudioToSpectrogram(src)), sourceFileName: 'a.wav' };
  const b = { ...(await processAudioToSpectrogram(dest)), sourceFileName: 'b.wav' };
  app().loadAudioDocument(a);
  app().replaceSelections({ id: 'quiet', startX: 0, endX: 0.5, startY: 0, endY: 1, type: 'time' });
  const times = sourceTimes(src.length, app().selections, false);
  assert.deepEqual(times, [{ start: 0, end: 2 * rate }]);
  assert.deepEqual(sourceTimes(src.length, app().selections, true), [{ start: 2 * rate, end: 4 * rate }]);
  app().setProcessorPanel('ambience');
  app().openFiles([{ audio: b }, { audio: { ...a, sourceFileName: 'c.wav' } }]);
  const pair = app().trackTools.ambience;
  assert.deepEqual([pair.source, pair.target, pair.selection], [0, 1, true]);
  const bed = learnTexture(await roomInput(src, times, -30, dest, signal));
  const effect = { ...pair, gain: -6, mode: 'dynamic' as const };
  app().setEffect(effect);
  app().undo();
  assert.equal(app().trackTools.ambience.gain, 0);
  app().redo();
  app().switchRecording(2);
  assert.equal(app().processorPanel, 'ambience');
  assert.equal(app().trackTools.ambience, effect);
  await assert.rejects(applyEffect(effect, signal, job.update, bed), /destination/);
  app().switchRecording(0);
  assert.equal(app().selections.length, 1);
  assert.equal(app().audioHistory.length, 1);
  app().switchRecording(1);
  const mix = matchMix(dest, bed, effect);
  const preview = mix.preview();
  const solo = mix.preview(true).read(0);
  assert.ok(Math.abs(tone(solo, rate, 100) - 0.005) < 0.0002);
  assert.ok(tone(solo, rate, 1000) < 0.0003);
  const dry = dest.read(0),
    wet = preview.read(0);
  assert.ok(rms(solo.map((v, i) => v + dry[i] - wet[i])) < 1e-7);
  await applyEffect(effect, signal, job.update, bed);
  assert.equal(app().audioHistory.length, 2);
  const result = app().audioHistory[1];
  assert.equal(result.operation.type, 'ambience');
  for (let c = 0; c < 2; c++) assert.deepEqual(result.audioBuffer.read(c), preview.read(c));
  app().undo();
  assert.equal(app().audioHistory[app().currentHistoryIndex], b);
  app().redo();
  assert.equal(app().audioHistory[app().currentHistoryIndex], result);
  app().switchRecording(0);
  assert.equal(app().audioHistory[0], a);
  assert.deepEqual(a.audioBuffer.read(0), samples);
  app().closeAudioDocument();
  assert.equal(app().processorPanel, null);
});
