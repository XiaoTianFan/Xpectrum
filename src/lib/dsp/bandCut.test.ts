import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PcmAudio, PAGE_SIZE } from './pcm';
import { reduceBand, processAudioToSpectrogram } from '../audioEngine';
import { checkBand, filterBand } from './bandCut';
import { decodeAudioFile } from '../importAudio';
import { encodePcmWav } from '../exportAudio';

const cut = { lowHz: 15800, highHz: 17300, depthDb: 18 };
const rate = 48000;
const tau = 2 * Math.PI / rate;

test('16 and 24 bit export round-trip signed PCM exactly, including odd mono data and page boundaries', async () => {
  for (const bits of [16, 24] as const) {
    const scale = 2 ** (bits - 1);
    const values = [-scale, -scale + 1, -1, 0, 1, scale / 2 + 1, scale - 1];
    const a = Float32Array.from({ length: PAGE_SIZE + 7 }, (_, i) => values[i % values.length] / scale);
    for (const planes of [[a], [a, a.slice().reverse()]]) {
      const pcm = PcmAudio.fromChannels(planes, rate);
      const wav = encodePcmWav(pcm, bits);
      const view = new DataView(wav);
      assert.equal(view.getUint16(34, true), bits);
      assert.equal(view.getUint32(40, true), pcm.length * pcm.numberOfChannels * bits / 8);
      assert.equal(view.getUint32(4, true), wav.byteLength - 8);
      assert.equal(wav.byteLength % 2, 0);
      const roundTrip = await decodeAudioFile(new File([wav], 'test.wav'));
      planes.forEach((p, c) => assert.deepEqual(roundTrip.read(c), p));
    }
  }
});

test('cut targets only the requested band and keeps the stereo channels and timeline intact', async () => {
  const n = 10 * PAGE_SIZE + 213;
  const left = Float32Array.from({ length: n }, (_, i) => .25 * Math.sin(tau * i * 16500));
  const right = Float32Array.from({ length: n }, (_, i) => .15 * Math.sin(tau * i * 1000) + .1 * Math.cos(tau * i * 20000));
  const original = PcmAudio.fromChannels([left, right], rate);
  const result = await reduceBand(original, cut);
  const audio = result.audioBuffer;
  assert.equal(result.duration, original.duration);
  assert.equal(audio.length, n);
  const l = audio.read(0), r = audio.read(1);
  for (let i = 800; i < n - 800; i++) {
    assert.ok(Math.abs(l[i] - left[i] * 10 ** (-18 / 20)) < 1e-6);
    assert.ok(Math.abs(r[i] - right[i]) < 1e-6);
  }
  // A one-shot convolution and independent tiles must agree even at the
  // outer edges of the file, and in the tail after the last FFT window.
  const [expectedL, expectedR] = filterBand([left, right], 0, n, cut, rate);
  assert.deepEqual(l, expectedL);
  assert.deepEqual(r, expectedR);
  assert.deepEqual(original.read(0), left);
  assert.deepEqual(original.read(1), right);
  assert.deepEqual(result.spectrogram, (await processAudioToSpectrogram(audio)).spectrogram);
});

test('the symmetric filter introduces no sample offset, including at a worker boundary', async () => {
  for (const rate of [44100, 96000]) {
    const pivot = PAGE_SIZE * 8;
    const impulse = new Float32Array(pivot + 2761);
    impulse[pivot] = .8;
    const { audioBuffer } = await reduceBand(PcmAudio.fromChannels([impulse], rate), cut);
    const out = audioBuffer.read(0);
    assert.equal(out.reduce((p, x, i) => x > out[p] ? i : p, 0), pivot);
    for (let i = 1; i <= 1600; i++) assert.ok(Math.abs(out[pivot - i] - out[pivot + i]) < 1e-7);
  }
});

test('invalid, cancelled or clipping edits never replace the source', async () => {
  const raw = PcmAudio.fromChannels([new Float32Array(110).fill(1.4)], rate);
  assert.ok(checkBand({ ...cut, lowHz: 17300 }, rate));
  await assert.rejects(reduceBand(raw, { ...cut, highHz: 31000 }), /Hz/);
  await assert.rejects(reduceBand(raw, cut), /clipping/);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(reduceBand(raw, cut, { signal: controller.signal, update() {} }), { name: 'AbortError' });
  assert.ok(raw.read(0).every(v => v === Math.fround(1.4)));
});
