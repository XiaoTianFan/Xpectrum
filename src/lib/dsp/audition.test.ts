import { test } from 'node:test';
import assert from 'node:assert/strict';
import { useAppStore, type SelectionArea } from '../../store';
import { editAudio, processAudioToSpectrogram } from '../audioEngine';
import { exportRecording } from '../exportAudio';
import { decodeAudioFile } from '../importAudio';
import { frequencyToNormalized } from '../spectrogramView';
import { PcmAudio } from './pcm';
import { PlaybackLoop, sharesTimeline } from './playbackLoop';
import { PlaybackWindow } from './playbackWindow';
import { RateWindow } from './playbackRate';

const rate = 48000;
const tone = (hz: number) => Float32Array.from({ length: 3 * rate + 147 },
  (_, i) => .25 * Math.sin(2 * Math.PI * hz * i / rate));
const pcm = PcmAudio.fromChannels([tone(750), tone(9000)], rate);
const area = (startX: number, endX: number, type: SelectionArea['type'] = 'rectangle'): SelectionArea => ({
  id: 'a', type, startX, endX, startY: frequencyToNormalized(1300, rate), endY: frequencyToNormalized(300, rate),
});
const box = [area(.113, .816)];

function close(actual: Float32Array, expected: Float32Array, tolerance = 2e-6) {
  assert.equal(actual.length, expected.length);
  let peak = 0;
  for (let i = 0; i < actual.length; i++) peak = Math.max(peak, Math.abs(actual[i] - expected[i]));
  assert.ok(peak < tolerance, 'Max sample difference ' + peak);
}

test('one-pass Solo matches a floating-point region export, including page boundaries, and ends at the last selection', async () => {
  const solo = new PlaybackLoop(pcm, box, 'solo', false);
  await solo.prepare();
  const rendered = await exportRecording(pcm, box, {
    scope: 'regions', channel: 'source', rate, depth: 32, bitrate: 192, format: 'wav',
  }, new AbortController().signal, () => {});
  const wav = await decodeAudioFile(new File([rendered], 'preview.wav'));
  assert.equal(solo.length, wav.length);
  assert.equal(solo.sampleAt(solo.length), Math.round(.816 * pcm.length));
  const stream = new PlaybackWindow(solo, 0);
  let position = 0;
  for (let part = stream.next(); part; part = stream.next()) {
    for (const [channel, samples] of part.channels.entries()) {
      close(samples, wav.read(channel, position, samples.length));
    }
    position += part.channels[0].length;
  }
  assert.equal(position, wav.length);
  assert.deepEqual(solo.read(0, position - 1, 4).slice(1), new Float32Array(3));
});

test('Solo and Invert reconstruct the original across a spectral loop, and retain unselected time without looping', async () => {
  const solo = new PlaybackLoop(pcm, box, 'solo');
  const inverted = new PlaybackLoop(pcm, box, 'invert');
  const remainder = new PlaybackLoop(pcm, box, 'invert', false);
  await Promise.all([solo.prepare(), inverted.prepare(), remainder.prepare()]);
  assert.ok(sharesTimeline(solo, inverted));
  assert.ok(!sharesTimeline(solo, remainder));
  assert.equal(remainder.length, pcm.length);
  for (const channel of [0, 1]) {
    const { start, end } = solo.ranges[0];
    const outside = remainder.read(channel, 0, pcm.length);
    assert.deepEqual(outside.subarray(0, start), pcm.read(channel, 0, start));
    assert.deepEqual(outside.subarray(end), pcm.read(channel, end));
    const original = pcm.read(channel, start, end - start);
    const ins = solo.read(channel, 0, solo.period);
    const outs = inverted.read(channel, 0, inverted.period);
    close(outs, outside.subarray(start, end));
    close(ins.map((x, i) => x + outs[i]), original);
    close(solo.read(channel, solo.period - 13, 25), new Float32Array([...ins.slice(-13), ...ins.slice(0, 12)]));
    close(channel ? outs.slice(2048, -2048) : ins.slice(2048, -2048), original.slice(2048, -2048));
  }
  for (const keep of [true, false]) {
    const stream = new RateWindow(solo, 0, 1.5, keep);
    const { channels } = stream.next();
    assert.ok(Math.max(...channels[0]) > .1);
    assert.ok(Math.max(...channels[1]) < .01);
  }
});

test('time-only solo and inverse use disjoint spans and never wrap a one-shot read', () => {
  const mono = PcmAudio.fromChannels([Float32Array.from({ length: 10 }, (_, i) => i + 1)], rate);
  const regions = [area(.6, .9, 'time'), area(.2, .5, 'time'), area(.3, .4, 'time')];
  const solo = new PlaybackLoop(mono, regions, 'solo', false);
  const rest = new PlaybackLoop(mono, regions, 'invert', false);
  assert.deepEqual([...solo.read(0, 0, 8)], [3,4,5,7,8,9,0,0]);
  assert.deepEqual([...rest.read(0, 0, 6)], [1,2,6,10,0,0]);
  assert.deepEqual([...new PlaybackLoop(mono, regions, 'invert').read(0, 1, 6)], [2,6,10,1,2,6]);
  assert.deepEqual([...new PlaybackLoop(mono, [area(0, 1, 'time')], 'invert').read(0, 4, 3)], [0,0,0]);
  assert.equal(solo.sampleAt(3), 6);
  assert.equal(solo.sampleAt(6), 9);
  assert.equal(rest.sampleAt(3), 9);
});

test('preview gain edges isolates the actual edit contribution at each hardness without modifying the source', async () => {
  const original = { ...await processAudioToSpectrogram(pcm), sourceFileName: 'mix.wav' };
  const gainDb = -9;
  const delta = 10 ** (gainDb / 20) - 1;
  for (const hardness of [0, 55, 100]) {
    const edit = await editAudio(original, { selections: box, channelStrategy: 'all', hardness, gainDb });
    const outside = new PlaybackLoop(pcm, box, 'invert', false, hardness);
    const inside = new PlaybackLoop(pcm, box, 'solo', false, hardness);
    await Promise.all([outside.prepare(), inside.prepare()]);
    const dry = pcm.read(0);
    const other = outside.read(0, 0, pcm.length);
    const target = new Float32Array(pcm.length);
    target.set(inside.read(0, 0, inside.length), inside.sampleAt(0));
    close(target.map((v, i) => v + other[i]), dry);
    close(dry.map((v, i) => v + delta * (v - other[i])), edit.audioBuffer.read(0));
    assert.deepEqual(dry, tone(750));
  }
});

test('monitor controls are mutually exclusive and reset on clearing, changing takes or discarding selections', async () => {
  const state = useAppStore.getState;
  const original = { ...await processAudioToSpectrogram(pcm), sourceFileName: 'mix.wav' };
  state().openFiles([{ audio: original }, { audio: original }]);
  state().toggleAudition('solo');
  assert.equal(state().audition, null);
  state().replaceSelections(box[0]);
  state().toggleAudition('solo');
  state().setPreviewGainEdges(true);
  state().toggleAudition('invert');
  assert.equal(state().audition, 'invert');
  assert.ok(state().previewGainEdges);
  state().toggleAudition('invert');
  assert.equal(state().audition, null);
  state().toggleAudition('solo');
  state().clearSelections();
  assert.equal(state().audition, null);
  state().replaceSelections(area(.25, .75, 'time'));
  state().toggleLoop();
  state().toggleAudition('invert');
  state().switchRecording(1);
  assert.equal(state().audition, null);
  assert.equal(state().previewGainEdges, false);
  assert.deepEqual(state().loopOverride.map(r => [r.startX, r.endX]), [
    [0, Math.round(.25 * pcm.length) / pcm.length],
    [Math.round(.75 * pcm.length) / pcm.length, 1],
  ]);
  state().closeAll();
});

test('inverted exports equal a full monitor pass across time, spectral and feathered loop cuts', async () => {
  for (const regions of [box, [area(.3,.7,'time')], [area(0,1,'time')]]) {
    for (const gainEdges of [undefined, 20]) for (const loopPass of [false, true]) {
      const source = new PlaybackLoop(pcm, regions, 'invert', loopPass, gainEdges);
      await source.prepare();
      const wav = await exportRecording(pcm, regions, {
        scope: 'inverse', format: 'wav', depth: 32, rate, channel: 'source', bitrate: 192, loopPass, gainEdges,
      }, new AbortController().signal, () => {});
      const result = await decodeAudioFile(new File([wav], 'inverse.wav'));
      assert.equal(source.period,result.length);
      for (const c of [0,1]) close(result.read(c),source.read(c,0,source.period));
    }
  }
});

test('inverted gain applies the residual even beyond the drawn frame range and at Nyquist', async () => {
  const input = pcm.read(0).map((x,i) => x + (i%2 ? .06 : -.06));
  const audio = PcmAudio.fromChannels([input], rate);
  const original = { ...await processAudioToSpectrogram(audio), sourceFileName: 'take.wav' };
  const selections = [area(.12,.21)];
  const residual = new PlaybackLoop(audio, selections, 'invert', false, 40);
  await residual.prepare();
  const edit = await editAudio(original, { selections, channelStrategy:'all', hardness:40, gainDb:-6, inverted:true });
  const samples = residual.read(0,0,audio.length);
  close(edit.audioBuffer.read(0),input.map((x,i) => x + (10 ** (-6/20)-1)*samples[i]));
  const state = useAppStore.getState;
  state().openFiles([{audio:original},{audio:original}]);
  state().replaceSelections(selections[0]);
  state().invertSelection();
  state().switchRecording(1);
  assert.equal(state().selectionInverted,false);
  state().switchRecording(0);
  assert.equal(state().selectionInverted,true);
  state().clearSelections();
  assert.equal(state().selectionInverted,false);
  state().closeAll();
});
