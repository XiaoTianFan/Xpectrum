import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { defaultEQ, coefficients, equalize, magnitude, type EQ } from '../processors/eq';
import { defaultGate, applyGate, detector, detect, gateDetector, gateTrace } from '../processors/gate';
import { measure, reachTarget } from '../processors/target';
import { useAppStore, type AudioHistoryState } from '../../store';
import { PcmAudio } from './pcm';

const rate = 48000;
function tone(db: number, hz = 1000, sr = rate, seconds = 2) {
  return Float32Array.from({ length: sr*seconds }, (_,i) =>
    Math.sin(2*Math.PI*hz*i/sr) * 10 ** (db / 20));
}
const near = (a: number, b: number, tolerance = .001) => assert.ok(Math.abs(a-b)<=tolerance, a+' vs '+b);
function rms(samples: Float32Array) {
  return Math.sqrt(samples.reduce((sum,x) => sum+x*x,0) / samples.length);
}
function eqSettings(): EQ {
  return { ...defaultEQ(rate), bands:[{ type:'bell', enabled:true, hz:1000, gain:-12, q:1.3 }] };
}

test('both EQ modes follow the displayed curve, including partial amount and zero bypass', () => {
  for (const phase of ['low','linear'] as const) {
    const eq = { ...eqSettings(), phase };
    for (const amount of [0,50,100]) {
      eq.amount = amount;
      const a = tone(-15), b = tone(-24,4400);
      const output = [a.slice(),b.slice()];
      equalize(output,rate,eq);
      for (const [c,hz] of [1000,4400].entries()) {
        if (!amount) assert.deepEqual(output[c],[a,b][c]);
        const level = rms(output[c].subarray(24000,72000)) / rms([a,b][c].subarray(24000,72000));
        near(level, magnitude(coefficients(eq,rate),hz,rate),.00001);
        if (!c) near(20*Math.log10(level),-12*amount/100);
      }
    }
  }
});

test('linear phase impulse is symmetric at a block boundary and does not wrap the tail', () => {
  const input = new Float32Array(98393), center = 32768;
  input[center] = 1;
  input[input.length-1] = .7;
  const eq = defaultEQ(rate);
  eq.phase = 'linear';
  eq.bands[0].gain = 7;
  eq.bands[2].type = 'notch';
  eq.bands[4].gain = -3;
  equalize([input], rate, eq);
  for (let i = 1; i < 20000; i++) near(input[center-i],input[center+i],.0000001);
  assert.ok(input[center] > .5);
  assert.ok(input.subarray(0,1024).every(x => Math.abs(x)<1e-7));
  assert.ok(input.at(-1) > .3);
});

test('cut, shelf, bell and notch use their selected responses at all supported rates', () => {
  for (const sr of [8000,44100,48000,192000]) {
    const eq = eqSettings(), band = eq.bands[0];
    const response = (hz: number) => magnitude(coefficients(eq,sr),hz,sr);
    band.type = 'lowShelf';
    near(response(0),10**(-12/20));
    near(response(sr/2),1);
    band.type = 'highShelf';
    near(response(0),1);
    near(response(sr/2),10**(-12/20));
    band.type = 'highpass';
    near(response(0),0);
    near(response(sr/2),1);
    band.type = 'lowpass';
    near(response(0),1);
    near(response(sr/2),0);
    band.type = 'notch';
    near(response(1000),0);
    band.enabled = false;
    near(response(1000),1);
  }
});

test('live EQ and rendered low-latency EQ agree and bypass leaves later recordings dry', async () => {
  const script = await readFile(new URL('../../../public/xpectrum-audio-worklet.js',import.meta.url),'utf8');
  const port = { onmessage:null, postMessage() {} };
  let player;
  runInNewContext(script, { sampleRate:rate, AudioWorkletProcessor:class { port = port; },
    registerProcessor:(_,ctor) => { player = new ctor(); } });
  const send = data => port.onmessage({data});
  const eq = defaultEQ(rate);
  eq.bands[2].gain = -9;
  eq.bands[0].type = 'highpass';
  const input = tone(-12), expected = input.slice();
  equalize([expected],rate,eq);
  send({type:'load',length:input.length,channels:[input]});
  send({type:'play',eq:coefficients(eq,rate),session:1});
  const run = () => {
    const out = [new Float32Array(128),new Float32Array(128)];
    player.process([], [out]);
    return out[0];
  };
  for (let i=0;i<20;i++) assert.deepEqual(run(),expected.slice(i*128,(i+1)*128));
  send({type:'eq',session:1});
  run(); run();
  assert.deepEqual(run(), input.slice(22*128,23*128));
  send({type:'play',session:2});
  send({type:'eq',eq:coefficients(eq,rate),session:1});
  assert.deepEqual(run(),input.slice(0,128));
});

test('gate shares detection across channels and its overlay matches mute, reduction, hold and both fades', async () => {
  const left = new Float32Array(rate).fill(.001);
  const right = left.slice();
  right.fill(.5,rate*.4,rate*.6);
  const audio = PcmAudio.fromChannels([left,right],rate);
  const d = await gateDetector(audio,new AbortController().signal);
  const contiguous = detector(rate,left.length);
  detect(contiguous,right);
  assert.deepEqual(d.peaks, contiguous.peaks);
  for (const mute of [true,false]) {
    const gate = { ...defaultGate, mute, threshold:-35, depth:20, attack:100, release:200, hold:50 };
    const overlay = gateTrace(d,gate);
    const planes = [left.slice(),right.slice()];
    applyGate(planes,rate,gate);
    const floor = mute ? 0 : .1;
    for (const [ms,expected] of [[30,floor],[350,.5+.5*floor],[400,1],[640,1],[750,.5+.5*floor],[850,floor]]) {
      near(overlay.gain[ms],expected);
      near(planes[0][ms*48]/.001,expected);
    }
    for (let i=0; i<1000; i++) near(planes[1][i*48]/right[i*48],overlay.gain[i]);
    if (mute) assert.equal(planes[0][1000],0);
  }
  const hard = [left.slice(),right.slice()];
  applyGate(hard,rate,{ ...defaultGate, mute:true, attack:0, release:0, hold:0 });
  assert.equal(hard[0][.4*rate-1],0);
  assert.equal(hard[0][.6*rate],0);
  assert.equal(hard[1][.6*rate-1],.5);
});

test('loudness uses static gain when sufficient and searches linked dynamics for peaks', () => {
  for (const sr of [44100,48000,96000]) {
    const data = tone(-22,1000,sr);
    const dry = [data.slice(),data.slice()];
    const plain = reachTarget(dry,sr,{kind:'loudness',lufs:-16,ceiling:-1});
    assert.equal(plain.reduction,0);
    near(plain.after.lufs,-16,.03);
    data[Math.floor(sr*.8)] = .99;
    const stereo = [data,data.map(v => -v/2)];
    const result = reachTarget(stereo,sr,{kind:'loudness',lufs:-12,ceiling:-2});
    assert.ok(result.trials > 1 && result.reduction > 6);
    const checked = measure(stereo,sr);
    near(checked.lufs,-12,.1);
    assert.ok(checked.peak <= -2);
    assert.ok(stereo[1].every((v,i) => v === -stereo[0][i]/2));
  }
});

test('intersample peaks and unattainable targets respect the ceiling, and silence never gets amplified', () => {
  const high = Float32Array.from({length:rate},(_,i)=> i%4 < 2 ? .8 : -.8);
  const result = reachTarget([high], rate, {kind:'loudness',lufs:-5,ceiling:-12});
  assert.ok(result.before.peak > 1);
  assert.ok(measure([high],rate).peak<=-12);
  assert.ok(result.after.lufs < -9);
  for (const data of [new Float32Array(rate),tone(-24).slice(0,10000)]) {
    assert.throws(() => reachTarget([data], rate, {kind:'loudness',lufs:-16,ceiling:-2}),/400 ms/);
  }
});

test('per-take EQ settings survive A/B switching while temporary playback previews never leak', () => {
  const file = () => ({ audioBuffer:PcmAudio.fromChannels([tone(-18)],rate), sampleRate:rate,
    sourceFileName:'Session.wav', duration:2 } as AudioHistoryState);
  const s = useAppStore.getState();
  s.openFiles([{audio:file()},{audio:file()}]);
  const eq = eqSettings();
  s.setEffect(eq);
  s.setMonitor({kind:'live'});
  s.switchRecording(1);
  assert.equal(useAppStore.getState().monitor,null);
  assert.notEqual(useAppStore.getState().trackTools.eq,eq);
  s.switchRecording(0);
  assert.equal(useAppStore.getState().trackTools.eq,eq);
  s.closeAll();
});
