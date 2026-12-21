import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PcmAudio } from '../dsp/pcm';
import { createAnalysis } from './extract';
import { defaults, ids, layout, reading, type Options } from './model';
import { inputBlock } from './run';
import { sessionFor } from './session';
import { peakColumns } from './waveform';
import { unzipSync, strFromU8 } from 'fflate';
import { buildDownload } from './download';
import type { DownloadOptions } from './prepare';
import { keyOf, rhythm } from './music';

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
  assert.equal(result.series.width[10], 100);
  assert.equal(result.series.correlation[10], -1);
  const mid = analyze(pcm, {input:'mid'});
  const { momentaryLUFS, shortTermLUFS, ...other } = mid.series;
  for (const values of Object.values(other)) assert.ok(values.every(Number.isFinite));
  assert.ok(momentaryLUFS.every(v => v === -Infinity));
  assert.ok(shortTermLUFS.every(v => v === -Infinity));
  assert.equal(mid.summary['Integrated LUFS'], '—');
  assert.deepEqual(mid.attacks, []);
  assert.equal(mid.series.width, undefined);
  assert.equal(mid.series.correlation, undefined);
  assert.ok(mid.series.pitch.every(x => x === 0));
  assert.equal(mid.summary['Tempo (BPM)'], '—');
  const quiet = PcmAudio.fromChannels([x.map(v => .001*v)], rate);
  assert.ok(analyze(quiet).series.pitch.every(x => !x));
  assert.ok(analyze(quiet,{gate:-75}).series.pitch[25] > 430);
  assert.deepEqual(pcm.read(0), tone(440));
  const text = await buildDownload(result, {
    dataset:'timeline', name:'Tone', formats:['csv'], unit:'seconds', settings:false, timeline:ids, summary:[],
  }).text();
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
  assert.deepEqual(s.getState().visible, ['pitch']);
  s.getState().toggle('tempo');
  s.getState().toggle('centroid');
  assert.deepEqual(s.getState().visible, ['pitch','tempo','centroid']);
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

test('fit zoom yields often and preserves extrema spanning several PCM pages per pixel', () => {
  const width = 23, stride = 65003;
  const samples = new Float32Array(width * stride);
  for (let i = 0; i < width; i++) {
    samples[i * stride + 32197] = i + 1;
    samples[(i + 1) * stride - 1] = -i - 1;
  }
  const audio = PcmAudio.fromChannels([samples], rate);
  let next = 0;
  for (const {x, lows, highs} of peakColumns(audio, {startX:0, endX:1}, width)) {
    assert.equal(x, next);
    assert.ok(lows.length * stride <= 262144);
    for (let i = 0; i < lows.length; i++) {
      assert.equal(lows[i], -next - 1);
      assert.equal(highs[i], next + 1);
      next++;
    }
  }
  assert.equal(next, width);
});

test('local tempo follows changes, leaves gaps and honors window and BPM bounds', () => {
  const times = [...Array.from({ length: 20 }, (_,i) => i*.6), ...Array.from({ length: 30 }, (_,i) => 12 + .4*i)];
  const a = () => new Float32Array(1200);
  const bpm = a(), density = a(), pulse = a();
  rhythm(times,.02,24,defaults,bpm,density,pulse);
  assert.equal(bpm[250],100);
  assert.equal(bpm[900],150);
  assert.ok(pulse[250] > 98 && pulse[900] > 98);
  assert.ok(density[250] < 1.8 && density[900] >= 2.4);
  const fast = a();
  rhythm(times,.02,24,{...defaults,tempoRange:'fast'},fast,a(),a());
  assert.ok(fast.every(v => !v || (v >= 120 && v <= 210)));
  const sparse = a();
  assert.equal(rhythm([1,1.5],.02,24,defaults,sparse,a(),a()),null);
  assert.ok(sparse.every(v => !v));
  const short = a(), long = a();
  const broken = [0,1,2,3,6,7,8,9];
  rhythm(broken,.02,24,{...defaults,tempoWindow:4},short,a(),a());
  rhythm(broken,.02,24,{...defaults,tempoWindow:12},long,a(),a());
  assert.equal(short[150],0);
  assert.equal(long[150],60);
  assert.equal(long[600],0);
});

test('spectral energy ratios and harmonic transitions are time aligned', () => {
  const x = tone(110), y = tone(2093);
  x.set(y.subarray(0,rate/2),rate/2);
  const { series } = analyze(PcmAudio.fromChannels([x],rate));
  assert.ok(series.bass[10] > 99 && series.brightness[10] < 1);
  assert.ok(series.bass[40] < 1 && series.brightness[40] > 99);
  assert.ok(series.chromaChange[27] > .8 && series.chromaChange[40] < .01);
});

test('multi-format downloads contain only selected data, timestamps and optional settings', async () => {
  const result = analyze(PcmAudio.fromChannels([tone(440)],rate));
  const options: DownloadOptions = { dataset:'timeline', name:'A/B', formats:['csv','tsv','json'],
    unit:'milliseconds', settings:true, timeline:['tempo','mel'], summary:['RMS (dBFS)'] };
  const zipped = buildDownload(result,options);
  const files = unzipSync(new Uint8Array(await zipped.arrayBuffer()));
  assert.equal(Object.keys(files).length,3);
  const data = JSON.parse(strFromU8(files['A-B-timeline.json']));
  assert.equal(data.rows.length,50);
  assert.deepEqual(data.columns.slice(0,3),['milliseconds','tempo','mel_1']);
  assert.equal(data.columns.length,26);
  assert.deepEqual(data.rows[1].slice(0,2),[20,null]);
  assert.equal(data.options.groups,undefined);
  assert.equal(data.melCentersHz.length,24);
  assert.ok(strFromU8(files['A-B-timeline.csv']).startsWith(data.columns.join(',')+'\n0.000000,,'));
  assert.ok(strFromU8(files['A-B-timeline.tsv']).startsWith(data.columns.join('\t')+'\n'));
  const summary = buildDownload(result,{...options, dataset:'summary', formats:['json'], settings:false});
  assert.deepEqual(JSON.parse(await summary.text()),{summary:{'RMS (dBFS)': -9.03}});
  const onsets = buildDownload({...result, attacks:[.3,.4]},{...options, dataset:'onsets',formats:['csv']});
  assert.equal(await onsets.text(),'milliseconds\n300.000000\n400.000000\n');
});

test('track loudness matches EBU R128 reference levels and both trailing windows', async () => {
  // Three seconds per level, stereo 1 kHz. Expected readings from FFmpeg ebur128.
  const x = tone(1000, 12).map((v, i) => v * 2 * 10 ** ([-18,-33,-12,-54][Math.floor(i/(rate*3))]/20));
  const pcm = PcmAudio.fromChannels([x,x],rate);
  const a = analyze(pcm,{groups:['level']},7);
  const { momentaryLUFS: m, shortTermLUFS: s } = a.series;
  const near = (actual: number, expected: number) => assert.ok(Math.abs(actual-expected) < .1, actual + ' vs ' + expected);
  near(Number(a.summary['Integrated LUFS']),-14.3);
  assert.equal(reading(a,'momentaryLUFS',19),'—');
  assert.equal(reading(a,'shortTermLUFS',149),'—');
  near(m[20],-18);
  near(s[150],-18);
  near(m[175],-33);
  near(s[175],-18.8);
  near(m[325],-12);
  near(s[325],-19.6);
  near(m[500],-54);
  near(s[500],-13.8);
  const b = analyze(pcm,{groups:['level'],stepMs:40,gate:-25},99);
  assert.equal(a.summary['Integrated LUFS'],b.summary['Integrated LUFS']);
  assert.deepEqual(b.series.momentaryLUFS,m.filter((_,i) => i%2 === 0));
  assert.deepEqual(b.series.shortTermLUFS,s.filter((_,i) => i%2 === 0));
  const options: DownloadOptions = { dataset:'timeline', name:'Levels', formats:['json'],
    unit:'seconds', settings:false, timeline:['momentaryLUFS','shortTermLUFS'], summary:['Integrated LUFS'] };
  const json = JSON.parse(await buildDownload(a,options).text());
  assert.deepEqual(json.rows[0],[0,null,null]);
  near(json.rows[175][1],-33);
  near(json.rows[175][2],-18.8);
  const summary = await buildDownload(a,{...options,dataset:'summary',formats:['csv']}).text();
  assert.ok(summary.includes('Integrated LUFS,'+a.summary['Integrated LUFS']));
});

test('LUFS counts source channels once, includes the last complete block and gates quiet clips', () => {
  const sr = 44100;
  const x = Float32Array.from({length:sr*.4},(_,i) => 10**(-18/20)*Math.sin(2*Math.PI*1000*i/sr));
  const run = (channels: Float32Array[], input: Options['input'] = 'source') =>
    analyze(PcmAudio.fromChannels(channels,sr),{input,groups:['level']},3).summary['Integrated LUFS'];
  assert.ok(Math.abs(Number(run([x])) + 21.01) < .1);
  assert.ok(Math.abs(Number(run([x,x])) + 18) < .1);
  assert.equal(run([x,x],'mid'),run([x]));
  assert.equal(run([x,x],'side'),'—');
  assert.equal(run([x.subarray(1)]),'—');
  assert.equal(run([x.map(v => v*.001)]),'—');
});
