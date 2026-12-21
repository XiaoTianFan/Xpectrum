import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AudioSample, AudioSampleSource, BufferTarget, MovOutputFormat, Output } from 'mediabunny';
import { processAudioToSpectrogram } from './audioEngine';
import { BLOCK, HOP_SIZE, WINDOW_SIZE } from './dsp/kernel';
import { openMedia, decodeAudioFile, decodeMediaFile, sourceChannels } from './importAudio';
import { trackBounds } from './trackTiming';
import { PAGE_SIZE } from './dsp/pcm';

function makeWave(bits: number, float: boolean, extended: boolean, length: number, channels = 2) {
  const size = (bits / 8) * channels * length;
  const fmt = extended ? 40 : 16;
  const array = new ArrayBuffer(12 + 12 + 8 + fmt + 8 + size);
  const d = new DataView(array);
  const four = (i: number, s: string) => new Uint8Array(array).set(new TextEncoder().encode(s), i);
  four(0, 'RIFF');
  d.setUint32(4, array.byteLength - 8, true);
  four(8, 'WAVEJUNK');
  d.setUint32(16, 3, true); // One pad byte
  four(24, 'fmt ');
  d.setUint32(28, fmt, true);
  d.setUint16(32, extended ? 65534 : float ? 3 : 1, true);
  d.setUint16(34, channels, true);
  d.setUint32(36, 44100, true);
  d.setUint32(40, 44100 * channels * bits / 8, true);
  d.setUint16(44, channels * bits / 8, true);
  d.setUint16(46, bits, true);
  if (extended) {
    d.setUint16(48, 22, true);
    d.setUint16(50, bits, true);
    d.setUint32(56, float ? 3 : 1, true);
    new Uint8Array(array).set([0, 0, 16, 0, 128, 0, 0, 170, 0, 56, 155, 113], 60);
  }
  four(32 + fmt, 'data');
  d.setUint32(36 + fmt, size, true);
  for (let i = 0; i < channels * length; i++) {
    const p = 40 + fmt + i * bits / 8;
    const value = (i % 5 - 2) / 2;
    if (float) {
      if (bits === 64) d.setFloat64(p, value, true);
      else d.setFloat32(p, value, true);
    } else {
      const n = Math.min(2 ** (bits - 1) - 1, value * 2 ** (bits - 1));
      if (bits === 8) d.setUint8(p, n + 128);
      else for (let b = 0; b < bits / 8; b++) d.setUint8(p + b, n >> (b * 8));
    }
  }
  return array;
}

test('WAV decoding ignores the MIME tag and supports PCM, float, WAVE_EXTENSIBLE and odd chunks', async () => {
  for (const bits of [8, 16, 24, 32, 64]) {
    for (const float of [false, true]) {
      if (float ? bits < 32 : bits === 64) continue;
      for (const extended of [true, false]) {
        for (const channels of [1, 2]) {
          const bytes = makeWave(bits, float, extended, 16, channels);
          const pcm = await decodeAudioFile(new File([bytes], 'no-extension', { type: 'application/octet-stream' }));
          assert.equal(pcm.numberOfChannels, channels);
          assert.equal(pcm.sampleRate, 44100);
          for (let c = 0; c < channels; c++) {
            const samples = pcm.read(c);
            for (let i = 0; i < 16; i++) {
              const expected = ((i * channels + c) % 5 - 2) / 2;
              assert.equal(samples[i], float ? expected : Math.fround(Math.min(1 - 2 ** (1 - bits), expected)));
            }
          }
        }
      }
    }
  }
});

test('overlapped WAV tiles match the standalone decoder and the full spectrum, including the last hop', async () => {
  const tile = BLOCK * HOP_SIZE;
  assert.equal(tile % PAGE_SIZE, 0);
  for (const [bits, float, length, channels] of [
    [8, false, 1, 1], [16, false, WINDOW_SIZE - 1, 2], [24, false, tile + WINDOW_SIZE - 1, 2],
    [24, false, tile + WINDOW_SIZE, 1], [32, false, tile * 2, 2], [32, true, 4 * tile + 13, 2],
    [64, true, tile * 3 + WINDOW_SIZE + 11, 2], [24, false, PAGE_SIZE + 3, 6],
  ] as const) {
    const raw = makeWave(bits, float, true, length, channels);
    if (float) {
      const view = new DataView(raw);
      for (const [i, value] of [NaN, Infinity, -Infinity, 2.25, -1.5].entries()) {
        if (bits === 32) view.setFloat32(80 + i * 4, value, true);
        else view.setFloat64(80 + i * 8, value, true);
      }
    }
    const file = new File([raw], 'raw');
    const reference = await processAudioToSpectrogram(await decodeAudioFile(file));
    const signal = new AbortController().signal;
    const progress: number[] = [];
    const { analysis, pcm, sourceDepth } = await openMedia(file, () => ({
      signal, update(value) { progress.push(value); },
    }));
    assert.equal(analysis.audioBuffer, pcm);
    assert.equal(pcm.length, length);
    assert.equal(pcm.sampleRate, 44100);
    assert.equal(sourceDepth, bits);
    assert.equal(analysis.channels, Math.min(channels, 2));
    assert.deepEqual(pcm.planes, reference.audioBuffer.planes);
    assert.deepEqual(analysis.spectrogram, reference.spectrogram);
    assert.equal(progress.at(-1), 1);
    if (channels <= 2) assert.deepEqual(progress, progress.slice().sort((a, b) => a - b));
    if (channels > 2) assert.equal((await sourceChannels(pcm)({signal, update() {}})).numberOfChannels, channels);
  }
});

test('cancelled or unreadable WAV imports stop scheduling and release the worker queue', async () => {
  const raw = makeWave(16, false, false, 15 * BLOCK * HOP_SIZE);
  const file = new File([raw], 'recording.wav');
  const controller = new AbortController();
  const slice = file.slice.bind(file);
  let reads = 0;
  file.slice = (start, end) => {
    assert.ok(end - start < 550000);
    reads++;
    return slice(start, end);
  };
  await assert.rejects(openMedia(file, () => ({
    signal: controller.signal, update() { controller.abort(); },
  })), { name: 'AbortError' });
  assert.ok(reads <= 9);
  const job = () => ({ signal: new AbortController().signal, update() {} });
  reads = 0;
  file.slice = (start, end) => {
    reads++;
    if (start) throw new Error('file unavailable');
    return slice(start, end);
  };
  await assert.rejects(openMedia(file, job), /could not be read/);
  assert.ok(reads <= 9);
  const next = new File([makeWave(24, false, false, 711)], 'next.wav');
  assert.equal((await openMedia(next, job)).analysis.audioBuffer.length, 711);
});

test('imports are paged, bounded and cancellable', async () => {
  const length = 18 * PAGE_SIZE + 29;
  const file = new File([makeWave(24, false, true, length)], 'recording.WAV');
  const slices: number[] = [];
  const slice = file.slice.bind(file);
  file.slice = (start, end) => { slices.push(end - start); return slice(start, end); };
  file.arrayBuffer = async () => { throw new Error('Whole-file read'); };
  const pcm = await decodeAudioFile(file);
  assert.ok(slices.length >= 3 && Math.max(...slices) <= 1048576);
  assert.equal(pcm.planes[1].at(-1)?.length, 29);
  assert.equal(pcm.length, length);
  const right = pcm.read(1);
  for (const i of [0, PAGE_SIZE, 10 * PAGE_SIZE, length - 1]) {
    assert.equal(right[i], Math.min(((i * 2 + 1) % 5 - 2) / 2, 1 - 2 ** -23));
  }
  const ctrl = new AbortController();
  await assert.rejects(decodeAudioFile(file, { signal: ctrl.signal, update: () => ctrl.abort() }), { name: 'AbortError' });
});

test('multichannel WAV preserves independent peaks for the stereo editor, including across pages', async () => {
  for (const count of [3,4,5,6,7,8]) {
    const pcm = await decodeAudioFile(new File([makeWave(16, false, false, 100000, count)], 'mix.wav'));
    assert.equal(pcm.numberOfChannels,2);
    assert.equal(pcm.sourcePeaks.channels,count);
    const raw=await sourceChannels(pcm)({signal:new AbortController().signal,update:()=>{}});
    assert.equal(raw.numberOfChannels,count);
    assert.equal(raw.length,pcm.length);
    for(let c=0;c<count;c++)assert.equal(raw.read(c,0,1)[0],Math.min(1-2**-15,(c%5-2)/2));
    const values = new Float32Array(count);
    pcm.sourcePeaks.read(pcm, 65520, 65630, values);
    const expected = count === 5 ? [1,.5,0,.5,1 - 2**-15] : Array(count).fill(1);
    assert.deepEqual([...values],expected);
  }
});

test('empty, truncated, unsupported and invalid WAV files get actionable errors', async () => {
  await assert.rejects(decodeAudioFile(new File([], 'empty.wav')), /empty/);
  await assert.rejects(decodeAudioFile(new File([makeWave(16, false, false, 10, 9)], 'nine.wav')), /eight audio channels/);
  const wav = makeWave(16, false, false, 10);
  await assert.rejects(decodeAudioFile(new File([wav.slice(0, -1)], 'cut.wav')), /incomplete/);
  new DataView(wav).setUint16(44, 0, true);
  await assert.rejects(decodeAudioFile(new File([wav], 'invalid.wav')), /incomplete/);
});

test('RF64 and BW64 honor ds64 lengths and skip large metadata before the format', async () => {
  const source = new Uint8Array(makeWave(24, false, true, 64));
  const encoder = new TextEncoder();
  for (const tag of ['RF64', 'BW64']) {
    const junk = 200000;
    const bytes = new Uint8Array(56 + junk + source.length - 24);
    const view = new DataView(bytes.buffer);
    bytes.set(encoder.encode(tag));
    view.setUint32(4, 0xffffffff, true);
    bytes.set(encoder.encode('WAVEds64'), 8);
    view.setUint32(16, 28, true);
    view.setUint32(20, bytes.length - 8, true);
    view.setUint32(28, 64 * 6, true);
    bytes.set(encoder.encode('JUNK'), 48);
    view.setUint32(52, junk, true);
    bytes.set(source.subarray(24), 56 + junk);
    view.setUint32(56 + junk + 52, 0xffffffff, true);
    const result = await decodeAudioFile(new File([bytes], 'take.wav'));
    assert.equal(result.length, 64);
    assert.equal(result.read(0, 0, 1)[0], -1);
    assert.equal(result.read(1, 0, 1)[0], -0.5);
    view.setUint32(28, 65 * 6, true);
    await assert.rejects(decodeAudioFile(new File([bytes], 'partial.wav')), /incomplete/);
  }
});

test('track timing keeps the first real sample whether or not the decoder trimmed AAC priming', () => {
  for (const frames of [240640, 241024, 241664]) {
    const start = frames < 241024 ? 0 : 1024;
    assert.deepEqual(trackBounds(frames, 48000, -1024 / 48000, 5), { start, length: 240000 });
  }
  assert.deepEqual(trackBounds(8192, 48000, 1.4, null), { start: 0, length: 8192 });
  assert.deepEqual(trackBounds(8192, 48000, 0, 120), { start: 0, length: 8192 });
});

// In-memory QuickTime fixtures exercise the demuxer without codec support in Node.
async function makeMovie(tracks: number[][]) {
  const target = new BufferTarget();
  const output = new Output({ format: new MovOutputFormat(), target });
  const sources = tracks.map((_, i) => {
    const source = new AudioSampleSource({ codec: 'pcm-f32' });
    output.addAudioTrack(source, {
      name: i ? 'Dub' : 'Original', languageCode: i ? 'fra' : 'eng', disposition: { default: i === tracks.length - 1 },
    });
    return source;
  });
  await output.start();
  for (let n = 0; n < 7; n++) {
    for (const [i, levels] of tracks.entries()) {
      const data = new Float32Array(3000 * levels.length);
      levels.forEach((v, c) => data.fill(v, c * 3000, (c + 1) * 3000));
      const sample = new AudioSample({
        data, format: 'f32-planar', numberOfChannels: levels.length, sampleRate: 48000, timestamp: 3000 * n / 48000,
      });
      await sources[i].add(sample);
      sample.close();
    }
  }
  await output.finalize();
  return new File([target.buffer], 'from Files', { type: 'application/octet-stream' });
}

test('QuickTime import discovers all tracks by content and decodes the default or a specific alternate', async () => {
  const file = await makeMovie([[.25, -.25], [.125]]);
  const { pcm, tracks } = await decodeMediaFile(file);
  assert.equal(tracks?.selected, 1);
  assert.equal(tracks?.labels.length, 2);
  assert.match(tracks.labels[1], /Dub.*FRA.*Mono/);
  assert.equal(pcm.length, 21000);
  assert.equal(pcm.sampleRate, 48000);
  assert.ok(pcm.read(0).every(v => v === .125));
  const other = await decodeMediaFile(tracks.file, undefined, 0);
  assert.equal(other.video, undefined, 'an audio-only movie must not show an empty picture window');
  assert.equal(other.tracks.selected, 0);
  assert.equal(other.pcm.numberOfChannels, 2);
  assert.ok(other.pcm.read(1).every(v => v === -.25));
  assert.ok(other.pcm.read(0).every(v => v === .25));
  await assert.rejects(decodeMediaFile(file, undefined, 8), /track/);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(decodeMediaFile(file, { signal: controller.signal, update() {} }), { name: 'AbortError' });
});

test('non-finite floating point movie samples cannot corrupt the spectrogram', async () => {
  const file = await makeMovie([[NaN, Infinity]]);
  const { pcm } = await decodeMediaFile(file);
  assert.ok(pcm.read(0).every(v => v === 0));
  assert.ok(pcm.read(1).every(v => v === 0));
});

test('5.1 video import folds the center and surrounds into stereo without the LFE', async () => {
  const file = await makeMovie([[.1, -.2, .3, .97, .4, -.5]]);
  const { pcm, tracks } = await decodeMediaFile(file);
  assert.ok(tracks?.downmixed);
  const raw=await sourceChannels(pcm)({signal:new AbortController().signal,update:()=>{}});
  assert.equal(raw.numberOfChannels,6);
  assert.equal(Math.round(100*raw.read(3,0,1)[0]),97);
  const peaks = new Float32Array(6);
  pcm.sourcePeaks.read(pcm, 0, pcm.length, peaks);
  assert.deepEqual([...peaks].map(v => Math.round(v*100)), [10,20,30,97,40,50]);
  assert.equal(pcm.numberOfChannels, 2);
  assert.ok(pcm.read(0).every(v => Math.abs(v - (.1 + .7 * Math.SQRT1_2)) < 1e-6));
  assert.ok(pcm.read(1).every(v => Math.abs(v - (-.2 - .2 * Math.SQRT1_2)) < 1e-6));
});

// Synthetic OpenDML AVI with a video stream before two soundtracks. The
// second segment and nested record both carry real, distinct PCM samples.
function makeAvi() {
  const chunk = (tag: string, ...parts: (string | Buffer)[]) => {
    const data = Buffer.concat(parts.map(part => typeof part === 'string' ? Buffer.from(part) : part));
    const header = Buffer.alloc(8);
    header.write(tag);
    header.writeUInt32LE(data.length, 4);
    return Buffer.concat([header, data, Buffer.alloc(data.length & 1)]);
  };
  const format = Buffer.from(makeWave(16, false, false, 1, 1), 32, 16);
  const stream = (type: string, disabled = false) =>
    chunk('LIST', 'strl', chunk('strh', type, Buffer.alloc(4), Buffer.from([Number(disabled), 0, 0, 0])),
      chunk('strf', format));
  const headers = chunk('LIST', 'hdrl', stream('vids'), stream('auds', true), stream('auds'));
  const one = chunk('LIST', 'movi', chunk('00dc', Buffer.alloc(1024 * 1024 + 1)), chunk('01wb', Buffer.from([0, 32])),
    chunk('LIST', 'rec ', chunk('JUNK', 'odd'), chunk('02wb', Buffer.from([0, 64, 0, 128]))));
  const two = chunk('LIST', 'movi', chunk('02wb', Buffer.from([0, 96])));
  return new File([chunk('RIFF', 'AVI ', headers, one), chunk('RIFF', 'AVIX', two)], 'untitled');
}

test('AVI reads the enabled audio stream across segments and skips large video chunks', async () => {
  const file = makeAvi();
  const reads: number[] = [];
  const slice = file.slice.bind(file);
  file.slice = (start, end) => { reads.push(end - start); return slice(start, end); };
  const { pcm, tracks, video } = await decodeMediaFile(file);
  assert.equal(video.file, file);
  assert.equal(video.offset, 0);
  assert.equal(tracks.selected, 1);
  assert.deepEqual(tracks.labels, ['1 · PCM · Mono', '2 · PCM · Mono']);
  assert.equal(pcm.sampleRate, 44100);
  assert.deepEqual([...pcm.read(0)], [.5, -1, .75]);
  assert.ok(Math.max(...reads) <= 256 * 1024);
  assert.ok(reads.reduce((sum, n) => sum + n, 0) < file.size / 2);
  assert.deepEqual([...(await decodeMediaFile(file, undefined, 0)).pcm.read(0)], [.25]);
  await assert.rejects(decodeMediaFile(file, undefined, 2), /track/);
});

test('truncated and cancelled AVI reads do not expose a partial track', async () => {
  const file = makeAvi();
  await assert.rejects(decodeMediaFile(new File([file.slice(0, -1)], 'cut.avi')), /incomplete/);
  const controller = new AbortController();
  const slice = file.slice.bind(file);
  file.slice = (start, end) => {
    if (start > 0) controller.abort();
    return slice(start, end);
  };
  await assert.rejects(decodeMediaFile(file, { signal: controller.signal, update() {} }), { name: 'AbortError' });
});
