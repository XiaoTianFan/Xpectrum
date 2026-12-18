import { test } from 'node:test';
import assert from 'node:assert/strict';
import { useAppStore, type AudioHistoryState } from '../../store';
import { PcmAudio } from '../dsp/pcm';
import { matchedDb, planMatch, playbackDb, type MatchSource } from '../loudnessMatch';
import { measureLevels, trackLevels } from './measureLevels';
import { sessionFor } from './session';

function tone(db: number, rate = 48000, seconds = 1, stereo = true) {
  const x = Float32Array.from({ length: Math.round(rate * seconds) },
    (_, i) => 10 ** (db / 20) * Math.sin(i * Math.PI * 2000 / rate));
  return PcmAudio.fromChannels(stereo ? [x, x.map(v => -v)] : [x], rate);
}
function file(audioBuffer: PcmAudio): AudioHistoryState {
  return { sourceFileName: 'same.wav', audioBuffer, sampleRate: audioBuffer.sampleRate,
    channels: audioBuffer.numberOfChannels, frames: 1, bins: 1, duration: audioBuffer.duration,
    spectrogram: { tiles: [], channels: 2, peakPower: 1, frames: 1 } };
}
const scan = (tracks: PcmAudio[]) => measureLevels(tracks, new AbortController().signal, () => {});
const source = (audio: PcmAudio, id: number, manual = 0): MatchSource =>
  ({ id, audio, manual, level: trackLevels.get(audio) });
const get = useAppStore.getState;

test('integrated LUFS is measured once per revision, with source-only reuse from Analysis', async () => {
  const a = tone(-18, 48000, 1.57);
  const b = tone(-18, 44100, 1.57, false);
  const analysis = sessionFor(a).getState();
  analysis.change({ input: 'mid', groups: ['level'] });
  await analysis.start();
  assert.ok(!trackLevels.has(a));
  analysis.change({ input: 'source' });
  await analysis.start();
  const level = trackLevels.get(a);
  assert.ok(Math.abs(level.lufs + 18) < .1);
  assert.equal(level, sessionFor(a).getState().result.sourceLevel);
  await scan([a, b, a]);
  assert.equal(trackLevels.get(a), level);
  assert.ok(Math.abs(trackLevels.get(b).lufs + 21) < .1);
  const copy = a.withPatches([]);
  await scan([copy]);
  assert.deepEqual(trackLevels.get(copy), level);
  const edit = a.withPatches([{ start: 0, samples: a.planes.map((_, c) => a.read(c).map(v => v / 2)) }]);
  const abort = new AbortController();
  abort.abort();
  await assert.rejects(measureLevels([edit], abort.signal, () => {}), { name: 'AbortError' });
  assert.ok(!trackLevels.has(edit));
  await scan([edit]);
  assert.ok(Math.abs(trackLevels.get(edit).lufs - level.lufs + 6.02) < .01);
  assert.equal(trackLevels.get(a), level);
});

test('match uses the audible reference, supports switching, linked adjustments, mute and manual restore', async () => {
  const tracks = [tone(-14), tone(-10, 44100), tone(-21)];
  await scan(tracks);
  const s = get();
  s.openFiles(tracks.map(audio => ({ audio: file(audio) })));
  s.setVolumeDb(-2);
  s.switchRecording(1);
  s.setVolumeDb(-1.1);
  const sources = tracks.map((a,i) => source(a,i,[-2,-1.1,0][i]));
  const plan = planMatch(sources, 0);
  s.setLoudnessMatch(plan);
  assert.equal(playbackDb(get()), -6);
  assert.equal(get().volumeDb, -1.1);
  s.switchRecording(2);
  assert.equal(playbackDb(get()), 5);
  s.setVolumeDb(3.5);
  s.switchRecording(0);
  assert.equal(playbackDb(get()), -3.5);
  s.setVolumeDb(-60);
  s.switchRecording(1);
  assert.equal(playbackDb(get()), -60);
  s.resetVolumeDb();
  assert.equal(playbackDb(get()), 0);
  assert.equal(get().loudnessMatch.reference, 0);
  s.switchRecording(2);
  assert.equal(playbackDb(get()), 11);
  s.setLoudnessMatch(planMatch(sources, 2, get().loudnessMatch));
  assert.equal(playbackDb(get()), 0);
  s.switchRecording(0);
  assert.equal(playbackDb(get()), -7);
  s.setLoudnessMatch(null);
  assert.equal(playbackDb(get()), -2);
  s.switchRecording(1);
  assert.equal(playbackDb(get()), -1.1);
  s.setLoudnessMatch(plan);
  s.switchRecording(0);
  s.closeAudioDocument();
  assert.equal(get().loudnessMatch, null);
  assert.equal(playbackDb(get()), -1.1);
  s.closeAll();
});

test('reserve sample headroom and maximum gain by reducing all takes together', async () => {
  const a = tone(-14), b = tone(-35);
  await scan([a, b]);
  const sources = [source(a, 0), source(b, 1)];
  const plan = planMatch(sources, 0);
  assert.equal(plan.reduction, 9);
  assert.equal(matchedDb(plan, 0, a, 0), -9);
  assert.equal(matchedDb(plan, 1, b, 0), 12);
  const spiky = planMatch([sources[0], { ...sources[1], level: { lufs: -21, peakDb: -1.25 } }], 0);
  assert.equal(matchedDb(spiky, 1, b, 0), 1.2);
  assert.equal(matchedDb(spiky, 0, a, 0), -5.8);
  const s = get();
  s.openFiles([{ audio: file(a) }, { audio: file(b) }]);
  s.setLoudnessMatch(plan);
  s.switchRecording(1);
  s.pushAudioHistory(file(a));
  assert.equal(playbackDb(get()), 0, 'do not boost an unmeasured edit');
  s.undo();
  assert.equal(playbackDb(get()), 12);
  s.switchRecording(0);
  s.resetVolumeDb();
  assert.equal(playbackDb(get()), 0);
  assert.equal(get().loudnessMatch, null);
  assert.match(get().processingWarning, /0 dB/);
  s.closeAll();
});

test('silent, gated, short and manually muted tracks do not establish a target or receive a boost', async () => {
  const tracks = [tone(-18), tone(-15), tone(-Infinity), tone(-82), tone(-10,48000,.39), tone(-25)];
  await scan(tracks);
  const sources = tracks.map((a,i) => source(a,i,i === 5 ? -60 : -2));
  const plan = planMatch(sources, 1);
  assert.equal(plan.gains.size, 2);
  for (const item of sources.slice(2)) {
    assert.equal(planMatch(sources, item.id), null);
    assert.equal(matchedDb(plan, item.id, item.audio, item.manual), item.manual);
  }
  assert.equal(planMatch(sources.slice(1), 1), null);
});
