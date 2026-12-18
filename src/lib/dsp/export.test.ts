import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SelectionArea } from '../../store';
import { exportName, exportRecording } from '../exportAudio';
import { decodeAudioFile } from '../importAudio';
import type { ExportOptions } from '../export/pcm';
import { exportPlan } from '../export/render';
import { PcmAudio } from './pcm';
import { BINS } from './kernel';
import { gainMask } from './feather';
import { fillMask, melMap } from './mask';
import { frequencyToNormalized } from '../spectrogramView';

const rate = 48000;
const tone = (hz: number, amp = .5, n = rate * 2) =>
  Float32Array.from({ length: n }, (_, i) => amp * Math.sin(i * hz * 2 * Math.PI / rate));
const options: ExportOptions = { channel: 'source', scope: 'all', format: 'wav', bitrate: 192, depth: 32, rate };
const sample = PcmAudio.fromChannels([tone(750), tone(9000)], rate);
const box = (startX: number, endX: number): SelectionArea => ({
  id: 'a', type: 'rectangle', startX, endX,
  startY: frequencyToNormalized(1200, rate), endY: frequencyToNormalized(300, rate),
});
const areas = [box(.625, .875), box(.125, .25), box(.2, .375)];
const signal = new AbortController().signal;
const encode = (changes: Partial<ExportOptions>, audio = sample, regions = areas) =>
  exportRecording(audio, regions, { ...options, ...changes }, signal, () => {});
const decode = async (blob: Blob) => decodeAudioFile(new File([blob], 'result.wav'));
const rms = (x: Float32Array) => Math.sqrt(x.reduce((a,b) => a + b*b, 0) / x.length);

test('range export merges overlaps in time order, skips gaps and keeps the selected matrix', async () => {
  assert.equal(exportName('Take/01.wav', 'mp3'), 'Take-01.mp3');
  assert.throws(() => exportPlan(sample, [], { scope: 'time' }));
  assert.deepEqual(exportPlan(sample, areas, { scope: 'time' }).ranges.map(({start,end}) => ({start,end})), [{ start: 12000, end: 36000 }, { start: 60000, end: 84000 }]);
  const l = sample.read(0), r = sample.read(1);
  for (const channel of ['left', 'right', 'mid', 'side'] as const) {
    const out = await decode(await encode({ scope: 'time', channel }));
    assert.equal(out.length, 48000);
    assert.equal(out.numberOfChannels, 1);
    const expected = Float32Array.from({ length: out.length }, (_, i) => {
      const j = i + (i < 24000 ? 12000 : 36000);
      return channel === 'left' ? l[j] : channel === 'right' ? r[j] : (l[j] + (channel === 'mid' ? r[j] : -r[j])) / 2;
    });
    assert.deepEqual(out.read(0), expected);
  }
  assert.deepEqual(sample.read(0), l);
  assert.deepEqual(sample.read(1), r);
  assert.deepEqual((await decode(await encode({}))).read(1), r);
});

test('isolated export reconstructs the selected band across chunks without source bleed or gain changes', async () => {
  const region = { ...box(0, 1), type: 'frequency' as const };
  const output = await decode(await encode({ scope: 'regions' }, sample, [region]));
  assert.equal(output.length, sample.length);
  assert.ok(rms(output.read(1, 2048, 90000)) < 1e-6);
  const expected = sample.read(0);
  const error = output.read(0).map((v, i) => v - expected[i]);
  assert.ok(rms(error.subarray(2048, -2048)) < 1e-6);
  const audio = PcmAudio.fromChannels([tone(750, .4, 231)], rate);
  const short = await decode(await encode({ scope: 'regions' }, audio, [region]));
  assert.equal(short.length, 231);
  assert.ok(short.read(0).every(x => Number.isFinite(x) && Math.abs(x) < .6));
  const time = [{ ...box(.25, .75), type: 'time' as const }];
  const fullBand = await decode(await encode({ scope: 'regions' }, sample, time));
  assert.deepEqual(fullBand.read(1), sample.read(1, 24000, 48000));
});

test('downsampling rejects frequencies above output Nyquist and keeps output duration and phase', async () => {
  const actual = await decode(await encode({ rate: 8000 }));
  assert.equal(actual.length, 16000);
  assert.equal(actual.sampleRate, 8000);
  assert.ok(rms(actual.read(1).subarray(150, -150)) < 1e-5);
  const reference = sample.read(0);
  assert.ok(rms(actual.read(0).map((v,i) => v - reference[i*6]).subarray(150,-150)) < .00001);
});

test('AIFF has a big-endian 80-bit rate, signed 24-bit tail and even padding', async () => {
  const source = PcmAudio.fromChannels([new Float32Array([-1, .5, -1 / 8388608])], 44100);
  const result = new DataView(await (await encode({ format: 'aiff', depth: 24, rate: 44100 }, source)).arrayBuffer());
  assert.equal(result.byteLength, 64);
  assert.equal(result.getUint32(4), 56);
  assert.equal(result.getUint32(22), 3);
  assert.equal(result.getUint16(28), 16398);
  assert.equal(result.getUint32(30), 44100 * 65536);
  assert.deepEqual([...new Uint8Array(result.buffer, 54)], [128,0,0,64,0,0,255,255,255,0]);
});

test('MP3 honors MPEG-1 rate, bit rate and mono/stereo mode', async () => {
  for (const mono of [true, false]) {
    const out = await encode({ format: 'mp3', channel: mono ? 'mid' : 'source', rate: 44100, bitrate: 192 });
    const bytes = new Uint8Array(await out.arrayBuffer());
    assert.ok(bytes.length > 47500);
    assert.deepEqual([bytes[0], bytes[1] & 254, bytes[2] >> 2], [255, 250, 44]);
    assert.equal((bytes[3] >> 6) === 3, mono);
  }
});

test('cancelling a long export stops before encoding the next chunk', async () => {
  const ctrl = new AbortController();
  await assert.rejects(exportRecording(sample, [], options, ctrl.signal, () => ctrl.abort()), { name: 'AbortError' });
});

test('hardness tapers only selected bins and frames, independently of tile boundaries', () => {
  const rows = melMap(rate, BINS).rows;
  const frames = 600;
  const original = new Uint8Array(BINS * frames);
  const hard = original.slice(), soft = original.slice();
  const window = [box(.39, .89)];
  const bounds = fillMask(window, 0, frames, frames, rows, original);
  gainMask(window, 0, frames, frames, rows, hard, rate, 100);
  assert.deepEqual(hard, original);
  assert.deepEqual(gainMask(window, 0, frames, frames, rows, soft, rate, 0), bounds);
  assert.ok(soft.every((x,i) => x <= hard[i]));
  const bin = 32;
  assert.ok(soft[234*BINS + bin] < 10 && soft[240*BINS + bin] > 10);
  assert.equal(soft[300*BINS + bin], 255);
  assert.ok(soft[300*BINS + bounds.dirtyBinRange.start] < 10);
  for (let i = 0; i < frames; i += 37) {
    const part = soft.slice(i * BINS, (i + 37) * BINS);
    const actual = new Uint8Array(part.length);
    gainMask(window, i, part.length / BINS, frames, rows, actual, rate, 0);
    assert.deepEqual(actual, part);
  }
  const full = [{ ...box(0,1), type: 'time' as const }];
  gainMask(full, 0, frames, frames, rows, soft, rate, 0);
  assert.ok(soft.every(x => x === 255));
});
