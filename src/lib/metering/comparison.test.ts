import assert from 'node:assert/strict';
import { test } from 'node:test';
import { useAppStore, type AudioHistoryState, type SelectionArea } from '../../store';
import { PcmAudio } from '../dsp/pcm';
import { PlaybackLoop } from '../dsp/playbackLoop';
import { meterSources, readReference } from './comparison';
import { MeterEngine } from './engine';
import { defaults } from './settings';
import type { Readings } from './analyzer';

function audio(rate: number, seconds: number, amplitude: number): AudioHistoryState {
  const samples = new Float32Array(Math.round(rate * seconds)).fill(amplitude);
  return {
    audioBuffer: PcmAudio.fromChannels([samples], rate),
    sourceFileName: rate + '.wav', channels: 1, sampleRate: rate, duration: seconds, frames: 1, bins: 1,
    spectrogram: { tiles: [], channels: 1, peakPower: 1, frames: 1 },
  };
}
const a = audio(48000, 6, .5), b = audio(44100, 4, .125), c = audio(32000, 5, .25);
const selection = (startX: number, endX: number): SelectionArea => ({
  type: 'time', id: String(startX), startX, endX, startY: 0, endY: 1,
});

test('A/B/C stores each edit history, zoom and selection while preserving elapsed seconds and loops', () => {
  const state = useAppStore.getState;
  const store = state();
  store.openFiles([a, b, c].map(audio => ({ audio })));
  assert.deepEqual(state().recordings.map(r => r.label), ['A', 'B', 'C']);
  assert.equal(state().activeRecording, 0);
  store.pushAudioHistory({ ...a });
  store.setSpectrogramView({ startX: .15, endX: .6 });
  store.replaceSelections(selection(.2, .3));
  store.addSelection(selection(.4, .6));
  store.setPlayheadProgress(25);
  store.toggleLoop();
  store.setIsPlaying(true);
  store.toggleComparison(1);
  store.switchRecording(1);
  assert.equal(state().audioHistory[0], b);
  assert.equal(state().audioHistory.length, 1);
  assert.equal(state().playheadProgress, 37.5);
  assert.equal(state().selections.length, 0);
  assert.equal(state().isPlaying, true);
  const loop = new PlaybackLoop(b.audioBuffer, state().loopOverride);
  assert.deepEqual(loop.ranges.map(r => [r.start, r.end]), [[52920, 79380], [105840, 158760]]);
  assert.deepEqual(state().comparison, [0, 1]);
  store.switchRecording(2);
  assert.deepEqual(state().comparison, [0, 1, 2]);
  assert.equal(state().playheadProgress, 30);
  store.switchRecording(0);
  assert.equal(state().currentHistoryIndex, 1);
  assert.equal(state().selections.length, 2);
  assert.equal(state().spectrogramView.startX, .15);
  store.closeAudioDocument();
  assert.equal(state().activeRecording, 1);
  assert.deepEqual(state().comparison, [1, 2]);
  store.closeAll();
  assert.equal(state().recordings.length, 0);
  assert.equal(state().isPlaying, false);
});

test('an A/B trip through a shorter mix only clips the current pass of a loop', () => {
  const state = useAppStore.getState;
  const s = state();
  s.openFiles([{ audio: a }, { audio: b }]);
  s.replaceSelections(selection(.5, .875));
  s.toggleLoop();
  s.switchRecording(1);
  const shorter = new PlaybackLoop(b.audioBuffer, state().loopOverride);
  assert.equal(shorter.period / b.sampleRate, 1);
  s.switchRecording(0);
  const longer = new PlaybackLoop(a.audioBuffer, state().loopOverride);
  assert.equal(longer.period / a.sampleRate, 2.25);
  s.closeAll();
});

test('switching to a shorter mix at its end stops instead of jumping to its beginning', () => {
  const s = useAppStore.getState();
  s.openFiles([{ audio: a }, { audio: b }]);
  s.setPlayheadProgress(85);
  s.setIsPlaying(true);
  s.switchRecording(1);
  assert.equal(useAppStore.getState().playheadProgress, 100);
  assert.ok(!useAppStore.getState().isPlaying);
  s.closeAll();
});

test('native sample grids share endpoints without drift and a finished reference has no stale reading', () => {
  const ref = PcmAudio.fromChannels([Float32Array.from({ length: 44100 * 4 }, (_, i) => i)], 44100);
  let pos = 0;
  for (let i = 0; i < a.audioBuffer.length; i += 1933) {
    const block = readReference(a.audioBuffer, i, i + 1933, ref);
    if (pos >= ref.length) assert.deepEqual(block, []);
    else for (const sample of block[0]) assert.equal(sample, pos++);
  }
  assert.equal(pos, ref.length);
});

test('overlay reads the same disjoint times on each wrap even at a different sample rate', () => {
  const loop = new PlaybackLoop(a.audioBuffer, [selection(0, .1), selection(.5, .6)]);
  const ref = PcmAudio.fromChannels([Float32Array.from({ length: 4 * 44100 }, (_, i) =>
    i < .6 * 44100 ? .25 : i >= 3 * 44100 && i < 3.6 * 44100 ? .5 : 1)], 44100);
  const [samples] = readReference(loop, .59 * 48000, 2.41 * 48000, ref);
  assert.equal(samples.length, 80262);
  assert.ok(samples.every(v => v === .25 || v === .5));
  assert.equal(samples[440], .25);
  assert.equal(samples[441], .5);
  assert.equal(samples[26901], .25);
});

test('one publication contains calibrated levels for each selected file and independent meter resets', () => {
  const store = useAppStore.getState();
  store.openFiles([{ audio: a }, { audio: b }, { audio: c }]);
  const engine = new MeterEngine();
  engine.configure(['levels', 'loudness']);
  engine.setComparison(meterSources(useAppStore.getState().recordings, [0, 1, 2], a));
  let frame: Readings | null;
  engine.observe(reading => frame = reading, 'levels');
  engine.play(a.audioBuffer, 0, 48000);
  assert.deepEqual(frame.comparison.map(l => l.label), ['A', 'B', 'C']);
  assert.deepEqual(frame.comparison.map(l => Math.round(l.reading.left.peak)), [-6, -18, -12]);
  assert.ok(frame.comparison.every(l => Math.abs(l.reading.seconds - 1) < .00001));
  engine.resetMeter('levels');
  assert.equal(frame, null);
  engine.play(a.audioBuffer, 48000, 96000);
  assert.ok(frame.comparison.every(l => Math.abs(l.reading.seconds - 2) < .00001));
  store.toggleComparison(1);
  store.toggleComparison(2);
  store.switchRecording(1);
  engine.setComparison(meterSources(useAppStore.getState().recordings, [0, 1, 2], b));
  engine.play(b.audioBuffer, 88200, 132300);
  assert.ok(frame.comparison.every(l => Math.abs(l.reading.seconds - 3) < .00001));
  assert.deepEqual(frame.comparison.map(l => l.label), ['A', 'B', 'C']);
  store.switchRecording(0);
  engine.setComparison(meterSources(useAppStore.getState().recordings, [0, 1, 2], a));
  engine.play(a.audioBuffer, 144000, 220000);
  assert.equal(frame.comparison[1].reading, null);
  assert.ok(frame.comparison[2].reading);
  engine.dispose();
  store.closeAll();
});

test('a paused overlay previews the same window in all tracks without adding it to playback totals', () => {
  const store = useAppStore.getState();
  store.openFiles([{ audio: a }, { audio: b }]);
  const engine = new MeterEngine();
  engine.configure(['levels', 'loudness']);
  engine.setComparison(meterSources(useAppStore.getState().recordings, [0, 1], a));
  let frame: Readings | null;
  engine.observe(reading => frame = reading, 'levels');
  assert.equal(engine.previewComparison(a.audioBuffer, 0), 0);
  assert.equal(frame, null);
  assert.equal(engine.previewComparison(a.audioBuffer, 48000 * 3.5), 3);
  assert.ok(frame.comparison.every(l => Math.abs(l.reading.seconds - 3) < .00001));
  engine.play(a.audioBuffer, 48000 * 3.5, 48000 * 3.75);
  assert.ok(frame.comparison.every(l => Math.abs(l.reading.seconds - .25) < .00001));
  // An ordinary pause keeps the measurement and a reset stays cleared.
  assert.equal(engine.previewComparison(a.audioBuffer, 48000 * 3.75), 0);
  assert.ok(frame.comparison.every(l => Math.abs(l.reading.seconds - .25) < .00001));
  engine.resetMeter('levels');
  assert.equal(engine.previewComparison(a.audioBuffer, 48000 * 3.75), 0);
  assert.equal(frame, null);
  const loop = new PlaybackLoop(a.audioBuffer, [selection(0, .1), selection(.5, .6)]);
  assert.equal(engine.previewComparison(loop, 48000 * 3), 1.2);
  assert.ok(frame.comparison.every(l => Math.abs(l.reading.seconds - 1.2) < .00001));
  engine.dispose();
  store.closeAll();
});

test('a paused comparison redraws a new meter and a changed scale without resuming or reviving cleared meters', () => {
  const store = useAppStore.getState();
  store.openFiles([{ audio: a }, { audio: b }]);
  const engine = new MeterEngine();
  engine.configure(['levels', 'loudness']);
  engine.setComparison(meterSources(useAppStore.getState().recordings, [0, 1], a));
  let levels: Readings | null, chart: Readings | null;
  engine.observe(reading => levels = reading, 'levels');
  engine.observe(reading => chart = reading, 'spectrum');
  engine.previewComparison(a.audioBuffer, 3 * 48000);
  engine.resetMeter('levels');
  engine.configure(['levels', 'loudness', 'spectrum']);
  assert.equal(levels, null);
  assert.ok(chart.comparison.every(layer => layer.reading?.spectrum));
  const previous = chart;
  const settings = structuredClone(defaults);
  settings.spectrum.high = 0;
  settings.spectrum.low = 12000;
  engine.setSettings('spectrum', settings);
  assert.notEqual(chart, previous);
  assert.equal(levels, null);
  assert.ok(chart.comparison.every(layer => layer.reading?.spectrum && layer.reading.loudness.blocks === 30));
  assert.equal(engine.previewComparison(a.audioBuffer, 3 * 48000), 3);
  engine.play(a.audioBuffer, 3 * 48000, 3.5 * 48000);
  assert.ok(levels.comparison.every(layer => layer.reading.loudness.blocks === 5));
  engine.dispose();
  store.closeAll();
});

test('a compare copy preserves the time, selection and original while independent history remains editable', () => {
  const state = useAppStore.getState;
  const s = state();
  s.openFiles([{ audio: a }]);
  s.setPlayheadProgress(50);
  s.replaceSelections(selection(.4, .6));
  s.toggleLoop();
  const copy = { ...a, sourceFileName: 'Reduced.wav' };
  s.compareCopy(copy);
  assert.deepEqual(state().comparison, [0, 1]);
  assert.equal(state().playheadProgress, 50);
  assert.equal(state().activeRecording, 1);
  assert.equal(state().audioHistory[0], copy);
  assert.equal(state().isLooping, true);
  s.pushAudioHistory({ ...copy });
  s.switchRecording(0);
  assert.equal(state().audioHistory[0], a);
  assert.equal(state().audioHistory.length, 1);
  assert.equal(state().selections.length, 1);
  s.closeAll();
});

test('double-speed overlays carry every sample through true peak and integrated loudness in one reply per tick', () => {
  const record = (rate: number) => PcmAudio.fromChannels([Float32Array.from({ length: rate * 4 }, (_, i) =>
    i === rate * 2 + 3 ? .9 : .25 * Math.sin(i * 2 * Math.PI * 441 / rate))], rate);
  const primary = { label: 'A', color: 'blue', audio: record(48000) };
  const b = { label: 'B', color: 'red', audio: record(44100) };
  const run = (pcm: PcmAudio, speed: number) => {
    const engine = new MeterEngine();
    engine.configure(['loudness', 'truePeak']);
    if (speed === 2) engine.setComparison({ primary, references: [b] });
    let last: Readings, updates = 0;
    engine.observe(frame => {
      if (frame) { last = frame; updates++; }
    });
    const step = pcm.sampleRate / 25 * speed;
    for (let i = 0; i < pcm.length; i += step) engine.play(pcm, i, i + step);
    assert.equal(updates, 100 / speed);
    engine.dispose();
    return last!;
  };
  const group = run(primary.audio, 2);
  for (const [i, source] of [primary, b].entries()) {
    const solo = run(source.audio, 1);
    const layer = group.comparison[i].reading;
    assert.ok(Number.isFinite(layer.loudness.integrated));
    assert.equal(layer.loudness.integrated, solo.loudness.integrated);
    assert.equal(layer.truePeak.left.hold, solo.truePeak.left.hold);
    assert.ok(layer.truePeak.left.hold > -1);
    assert.ok(Math.abs(layer.seconds - 4) < 1e-8);
  }
});

test('listening gain belongs to the open take across switches, edits, copies and closing', () => {
  const state = useAppStore.getState;
  const s = state();
  s.openFiles([a,b].map(audio => ({audio})));
  assert.equal(state().volumeDb,0);
  s.setVolumeDb(-7.4);
  s.switchRecording(1);
  assert.equal(state().volumeDb,0);
  s.setVolumeDb(24);
  assert.equal(state().volumeDb,12);
  s.setVolumeDb(5.6);
  s.setIsPlaying(true);
  s.switchRecording(0);
  assert.equal(state().volumeDb,-7.4);
  s.pushAudioHistory({...a});
  s.undo();
  assert.equal(state().volumeDb,-7.4);
  s.compareCopy({...a});
  assert.equal(state().volumeDb,-7.4);
  s.setVolumeDb(-65);
  assert.equal(state().volumeDb,-60);
  s.closeAudioDocument();
  assert.equal(state().volumeDb,5.6);
  s.closeAudioDocument();
  assert.equal(state().volumeDb,-7.4);
  s.closeAll();
  assert.equal(state().volumeDb,0);
});

test('different soundtracks in one movie restore their own playback dB', () => {
  const state = useAppStore.getState;
  const s = state();
  const take = (selected: number) => ({audio:a, tracks:{file: {} as File, labels:['A','B'], selected, downmixed:false}});
  s.openFiles([take(0)]);
  s.setVolumeDb(2);
  s.openFiles([take(1)],true);
  assert.equal(state().volumeDb,0);
  s.setVolumeDb(-8);
  s.openFiles([take(0)],true);
  assert.equal(state().volumeDb,2);
  s.openFiles([take(1)],true);
  assert.equal(state().volumeDb,-8);
  s.closeAll();
});
