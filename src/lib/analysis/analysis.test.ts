import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PcmAudio } from '../dsp/pcm';
import { createAnalysis } from './extract';
import { defaults, layout, type Options } from './model';
import { inputBlock } from './run';
import { sessionFor } from './session';
import { peakColumns } from './waveform';
import { csv } from './download';
import { keyOf, tempo } from './music';

const rate = 48000;
const tone = (hz: number, duration = 1) => Float32Array.from({ length: duration*rate },
  (_, i) => .5 * Math.sin(i * 2*Math.PI * hz / rate));
function analyze(pcm: PcmAudio, changes?: Partial<Options>, batch = 8) {
  const options = { ...defaults, ...changes };
  const job = createAnalysis(pcm.sampleRate, pcm.length, options);
  const { frames, hop, window } = layout(pcm.sampleRate, pcm.length, options);
  for (let first = 0; first < frames; first += batch) {
    job.push(inputBlock(pcm, options, first, Math.min(frames-first,batch), hop, window));
  }
  return job.finish();
}

test('packed stereo preserves anti-phase tones and distinguishes Mid, Side and quiet inputs', async () => {
  const x = tone(440), pcm = PcmAudio.fromChannels([x, x.map(v => -v)], rate);
  const result = analyze(pcm);
  for (const input of ['source','left','right','side'] as const) {
    const {series,summary} = input === 'source' ? result : analyze(pcm,{input});
    assert.ok(Math.abs(series.pitch[10] - 440) < .3);
    assert.ok(Math.abs(series.centroid[10] - 440) < 1);
    assert.ok(Math.abs(series.rms[10] + 9.03) < .1);
    assert.equal(summary['RMS (dBFS)'], -9.03);
    assert.ok(Math.abs(Number(summary['A4 tuning (Hz)'])-440) < .3);
    assert.equal(summary['Key estimate'], '—');
    assert.ok(series.salience[10] > 98);
    assert.ok(series.chroma[10*12 + 9] > .95);
    assert.equal(series.mel.length, result.frames*24);
    assert.equal(series.mfcc.length, result.frames*13);
  }
  const mid = analyze(pcm, {input:'mid'});
  for (const values of Object.values(mid.series)) assert.ok(values.every(Number.isFinite));
  assert.deepEqual(mid.attacks, []);
  assert.ok(mid.series.pitch.every(x => x === 0));
  assert.equal(mid.summary['Tempo (BPM)'], '—');
  const quiet = PcmAudio.fromChannels([x.map(v => .001*v)], rate);
  assert.ok(analyze(quiet).series.pitch.every(x => !x));
  assert.ok(analyze(quiet,{gate:-75}).series.pitch[25] > 430);
  assert.deepEqual(pcm.read(0), tone(440));
  const text = await csv(result).text();
  assert.ok(text.startsWith('seconds,pitch,centroid,onsets,rolloff'));
  assert.match(text, /mfcc_12/);
  assert.equal(text.trim().split('\n').length, result.frames+1);
});

test('block boundaries are invisible and selected pipelines, onsets and tempos follow source time', () => {
  const signal = tone(523.25, 6).map((v,i) => v*Math.exp(-20*((i/rate+.3)%.5)));
  const pcm = PcmAudio.fromChannels([signal], rate);
  const a = analyze(pcm, {groups:['rhythm','level']}, 7);
  const b = analyze(pcm, {groups:['rhythm','level']}, 101);
  assert.deepEqual(a,b);
  assert.equal(a.series.mel, undefined);
  assert.equal(a.summary['Tempo (BPM)'], 120);
  assert.equal(a.attacks.length, 12);
  a.attacks.forEach((t,i) => assert.ok(Math.abs(t-(.2+.5*i))<=.021));
  assert.equal(tempo([1,1.5],.02), null);
  assert.equal(keyOf(Float64Array.from([5,0,0,0,3,0,0,3,0,0,0,0])), 'C major');
  assert.equal(keyOf(Float64Array.from([5,0,0,3,0,0,0,3,0,0,0,0])), 'C minor');
  assert.ok(layout(96000, 96000*3600, defaults).frames <= 60000);
});

test('analysis is per immutable recording, with cancellable jobs, selective traces and undo reuse', async () => {
  const pcm = PcmAudio.fromChannels([tone(261)], rate);
  const s = sessionFor(pcm);
  const other = sessionFor(PcmAudio.fromChannels([tone(392)], rate));
  const run = s.getState().start();
  s.getState().cancel();
  await run;
  assert.equal(s.getState().result, undefined);
  await s.getState().start();
  assert.ok(s.getState().result);
  s.getState().toggle('mel');
  s.getState().toggle('pitch');
  assert.equal(other.getState().result, undefined);
  assert.equal(sessionFor(pcm.withPatches([{start:0,samples:[new Float32Array(300)]}])).getState().result, undefined);
  assert.equal(sessionFor(pcm).getState().result,s.getState().result);
  assert.equal(sessionFor(pcm).getState().lane,'mel');
  assert.ok(!s.getState().visible.includes('pitch'));
});

test('waveform peak buckets are exact across pages, zoom and edit boundaries', () => {
  const x = tone(1700,3);
  x[16384] = .96;
  const pcm = PcmAudio.fromChannels([x],rate);
  for (const audio of [pcm,pcm.withPatches([{ start: 16384, samples:[new Float32Array([-.85])] }])]) {
    const source = audio.read(0);
    for (const scale of [1,.02]) {
      const view = {startX: scale === 1 ? 0 : .1, endX: scale === 1 ? 1 : .12};
      const width = 347;
      const step = (view.endX-view.startX)*source.length/width;
      for (const {x,lows,highs} of peakColumns(audio,view,width)) {
        for (let i=0;i<lows.length;i++) {
          const points = source.subarray(view.startX*source.length + step*(x+i),view.startX*source.length + step*(x+i+1));
          assert.equal(lows[i],Math.min(...points));
          assert.equal(highs[i],Math.max(...points));
        }
      }
    }
  }
});
