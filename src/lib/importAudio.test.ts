import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodeAudioFile } from './importAudio';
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

test('empty, truncated, multichannel and invalid WAV files get actionable errors', async () => {
  await assert.rejects(decodeAudioFile(new File([], 'empty.wav')), /empty/);
  await assert.rejects(decodeAudioFile(new File([makeWave(16, false, false, 10, 6)], 'six.wav')), /mono and stereo/);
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
