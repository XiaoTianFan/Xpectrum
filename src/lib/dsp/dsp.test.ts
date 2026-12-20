import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { editAudio, frameCount, processAudioToSpectrogram } from '../audioEngine';
import { stft, istft } from '../fft';
import { encodePcm16Wav } from '../exportAudio';
import { applyGainEdit } from '../gainEditCommand';
import { AudioHistoryState, SelectionArea, useAppStore } from '../../store';
import { BINS, BLOCK, HOP_SIZE as H, WINDOW_SIZE as N, javascriptKernel, wasmKernel } from './kernel';
import { editSpans, fillMask, melMap } from './mask';
import { PAGE_SIZE, PcmAudio, playbackUpdate } from './pcm';
import { addDelta, inputSpan, processBlock } from './process';

const rate = 48000;
const bytes = await readFile(new URL('./kernel.wasm', import.meta.url));
const native = wasmKernel((await WebAssembly.instantiate(bytes)).instance);
const js = javascriptKernel();

function noise(length: number, seed = 7) {
  return Float32Array.from({ length }, () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return (seed / 2 ** 32 - 0.5) * 0.25;
  });
}

function box(startX: number, endX: number): SelectionArea {
  return { id: 'r', type: 'rectangle', startX, endX, startY: 0.25, endY: 0.625 };
}

function close(a: Float32Array, b: Float32Array, tolerance: number) {
  assert.equal(a.length, b.length);
  let max = 0;
  for (let i = 0; i < a.length; i++) max = Math.max(max, Math.abs(a[i] - b[i]));
  assert.ok(max < tolerance, `max difference ${max} exceeds ${tolerance}`);
}

test('SIMD matches the reference FFT for partial groups, mono, stereo and inverse transforms', () => {
  for (const count of [1, 3, 4, 17, 64, BLOCK - 1, BLOCK]) {
    const samples = noise((count + 3) * H);
    const weights = Uint8Array.from(noise(count * BINS), v => (v + 0.125) * 1020);
    for (const kernel of [js, native]) {
      kernel.input.set(samples);
      kernel.weights.set(weights);
      kernel.rowBins.set(melMap(rate, BINS).bins);
      kernel.analyze(count, BINS, 0);
      kernel.gain(count, -0.75);
    }
    close(native.output.subarray(0, samples.length), js.output.subarray(0, samples.length), 1e-6);
    close(native.peaks.subarray(0, count), js.peaks.subarray(0, count), 1e-4);
    let largest = 0;
    for (let i = 0; i < count * BINS; i++) largest = Math.max(largest, Math.abs(native.levels[i] - js.levels[i]));
    assert.ok(largest <= 1, `power difference of ${largest} codes`);

    if (count > 64) continue;
    for (const width of [1, 3, 4, 300, BINS - 2, BINS - 1, BINS + 1]) {
      for (const kernel of [js, native]) {
        kernel.input.set(samples);
        kernel.readBand(count, width);
      }
      const length = count * width * 2;
      close(native.output.subarray(0, length), js.output.subarray(0, length), 1e-5);
      for (const kernel of [js, native]) {
        kernel.input.set(kernel.output.subarray(0, length));
        kernel.inverseBand(count, width);
      }
      close(native.output.subarray(0, samples.length), js.output.subarray(0, samples.length), 1e-6);
    }
  }
});

test('a repeated frequency column matches an expanded mask including partial SIMD groups', () => {
  const column = Uint8Array.from(noise(BINS), v => (v + 0.125) * 1020);
  for (const count of [1, 2, 3, 5, BLOCK, BLOCK + 7]) {
    const samples = noise((count + 3) * H);
    for (const kernel of [native, js]) {
      kernel.input.set(samples);
      for (let f = 0; f < count; f++) kernel.weights.set(column, f * BINS);
      kernel.gain(count, -0.8);
      const expected = kernel.output.slice(0, samples.length);
      kernel.weights.fill(0, BINS);
      kernel.gain(count, -0.8, true);
      assert.deepEqual(kernel.output.subarray(0, samples.length), expected);
    }
  }
});

test('SIMD normalization agrees at both file edges and counts clips only in owned hops', () => {
  const frames = 700;
  for (const start of [0, 1, BLOCK, frames - BLOCK]) {
    const offset = Math.min(4, start) * H;
    const length = (BLOCK + 3) * H;
    const owned = start + BLOCK === frames ? length : BLOCK * H;
    const signal = noise(length, start);
    const expected = signal.slice();
    const delta = noise(length, start + 9);
    for (let i = 10; i < length; i += 32) delta[i] = 2;
    delta[5] = 0;
    const count = addDelta(expected, delta, start, frames, owned);
    native.input.set(signal, offset);
    native.output.set(delta, offset);
    assert.equal(native.mix!(offset, length, start, frames, owned), count);
    close(native.input.subarray(0, length), expected, 1e-6);
  }
});

test('time, frequency, fractional edges, reversed selections and disjoint spans', () => {
  const rows = melMap(rate, BINS).rows;
  const weights = new Uint8Array(8 * BINS);
  const sel = box(0.8125, 0.25);
  const rect = fillMask([sel], 0, 8, 8, rows, weights)!;
  assert.deepEqual(rect.dirtyFrameRange, { start: 2, end: 6 });
  assert.equal(weights[6 * BINS + rect.dirtyBinRange.start], 128);
  assert.equal(weights[3 * BINS + rect.dirtyBinRange.end], 255);
  const freq = fillMask([{ ...sel, type: 'frequency' }], 0, 8, 8, rows, weights)!;
  assert.deepEqual(freq.dirtyFrameRange, { start: 0, end: 7 });
  const time = fillMask([{ ...sel, type: 'time' }], 0, 8, 8, rows, weights)!;
  assert.deepEqual(time.dirtyBinRange, { start: 0, end: BINS - 1 });
  assert.equal(fillMask([box(0.5, 0.5)], 0, 8, 8, rows, weights), null);
  assert.deepEqual(editSpans([box(0, 0.125), box(0.875, 1)], 1024),
    [{ start: 0, end: 132 }, { start: 892, end: 1024 }]);
});

test('window deltas agree with a complete spectral rebuild across block boundaries', () => {
  const frames = 550;
  const signal = noise((frames + 3) * H + 99);
  const selected = box(50 / frames, 505 / frames);
  const { real, imag } = stft(signal, N, H);
  const rows = melMap(rate, BINS).rows;
  for (let f = 50; f < 505; f++) {
    for (let k = 1; k < BINS; k++) {
      if (rows[k] < BINS / 4 || rows[k] >= BINS * 0.625) continue;
      for (const index of [k, N - k]) {
        real[f][index] *= 0.5;
        imag[f][index] *= 0.5;
      }
    }
  }
  const expected = istft(real, imag, N, H, signal.length);
  const output = signal.slice();
  const [span] = editSpans([selected], frames);
  const step = BLOCK;
  for (let start = span.start; start < span.end; start += step) {
    const end = Math.min(span.end, start + step);
    const input = inputSpan({ start, end }, frames, true);
    const block = processBlock(native, {
      start, end, frames, sampleCount: signal.length, sampleRate: rate,
      samples: [signal.slice(input.start, input.start + input.length)],
      gain: { gainDb: 20 * Math.log10(0.5), channelStrategy: 'all', selections: [selected] },
    })!;
    output.set(block.patch!.samples[0], block.patch!.start);
  }
  close(output.subarray(50 * H, 508 * H), expected.subarray(50 * H, 508 * H), 1e-6);
  assert.deepEqual(output.subarray(0, 50 * H), signal.subarray(0, 50 * H));
  assert.deepEqual(output.subarray(508 * H), signal.subarray(508 * H));
});

test('very short clips, silence, the final partial hop and clipped sample reporting', async () => {
  for (const length of [79, N, N + 1, N + 2 * H, 5001]) {
    const source = PcmAudio.fromChannels([noise(length)], rate);
    const original = await processAudioToSpectrogram(source);
    const state = { ...original, sourceFileName: 'test.wav' };
    const edit = await editAudio(state, {
      selections: [{ ...box(0, 1), type: 'time' }], gainDb: 24, channelStrategy: 'all',
    });
    assert.ok(edit);
    assert.equal(edit.audioBuffer.length, length);
    const data = edit.audioBuffer.read(0);
    assert.ok(data.every(x => Math.abs(x) <= 1));
    const tail = (frameCount(length) + 3) * H;
    // The last partial hop must receive the edit too.
    if (length > tail) assert.notDeepEqual(data.slice(tail), source.read(0).slice(tail));
    assert.equal(data.filter(x => Math.abs(x) === 1).length, edit.clippedSamples);
    const check = await processAudioToSpectrogram(edit.audioBuffer);
    assert.deepEqual(edit.spectrogram, check.spectrogram);
  }
  const silent = await processAudioToSpectrogram(PcmAudio.fromChannels([new Float32Array(32)], rate));
  assert.equal(silent.spectrogram.peakPower, 0);
});

test('local edits retain history and channel isolation, worklet patches and WAV match', async () => {
  const length = H * 780 + 37;
  const left = noise(length);
  const right = noise(length, 12);
  const pcm = PcmAudio.fromChannels([left, right], rate);
  const original: AudioHistoryState = { ...await processAudioToSpectrogram(pcm), sourceFileName: 'test.wav' };
  const store = useAppStore.getState();
  store.loadAudioDocument(original);
  const sel = box(0.326, 0.34);
  assert.equal(await applyGainEdit({ selections: [sel], gainDb: 6, channelStrategy: 'right' }), true);
  const edited = useAppStore.getState().audioHistory[1];
  assert.equal(edited.audioBuffer.planes[1][0], pcm.planes[1][0]);
  assert.equal(edited.spectrogram.tiles[2], original.spectrogram.tiles[2]);
  assert.ok(edited.audioBuffer.planes[0].every((page, i) => page === pcm.planes[0][i]));
  assert.deepEqual(edited.audioBuffer.read(0), left);
  assert.notDeepEqual(edited.audioBuffer.read(1), right);
  assert.deepEqual(pcm.read(1), right);
  const check = await processAudioToSpectrogram(edited.audioBuffer);
  assert.deepEqual(edited.spectrogram, check.spectrogram);
  const load = playbackUpdate(null, pcm).message;
  assert.equal(load.type, 'load');
  const update = playbackUpdate(pcm, edited.audioBuffer).message;
  assert.equal(update.type, 'patch');
  for (const patch of update.patches) load.channels[patch.channel].set(patch.samples, patch.offset);
  assert.deepEqual(load.channels[1], edited.audioBuffer.read(1));
  const wav = new DataView(encodePcm16Wav(edited.audioBuffer));
  assert.equal(wav.byteLength, 44 + 4 * length);
  assert.equal(wav.getUint16(22, true), 2);
  assert.equal(wav.getUint32(24, true), rate);
  for (const i of [0, PAGE_SIZE - 1, PAGE_SIZE, Math.round(length * 0.33), length - 1]) {
    const v = load.channels[1][i];
    assert.equal(wav.getInt16(44 + i * 4 + 2, true), Math.min(32767, Math.round(v * 32768)) || 0);
  }
  store.undo();
  assert.equal(useAppStore.getState().currentHistoryIndex, 0);
  store.redo();
  assert.equal(useAppStore.getState().currentHistoryIndex, 1);
});

test('shared pages survive multiple edits, a branched history and eviction of the first entry', async () => {
  const source = PcmAudio.fromChannels([noise(H * 650 + 107)], rate);
  const original = { ...await processAudioToSpectrogram(source), sourceFileName: 'source.wav' };
  const store = useAppStore.getState();
  store.loadAudioDocument(original);
  const id = useAppStore.getState().documentId;
  const first = await editAudio(original, { gainDb: -5, channelStrategy: 'all', selections: [box(0.21, 0.79)] });
  const saved = first!.audioBuffer.read(0);
  const state = { ...original, ...first };
  store.pushAudioHistory(state);
  const second = await editAudio(state, { gainDb: 4, channelStrategy: 'all', selections: [box(0.5, 0.54)] });
  assert.deepEqual(first!.audioBuffer.read(0), saved);
  assert.notDeepEqual(second!.audioBuffer.read(0), saved);
  assert.deepEqual(second!.spectrogram, (await processAudioToSpectrogram(second!.audioBuffer)).spectrogram);
  store.pushAudioHistory({ ...state, ...second });
  store.setIsProcessing(true);
  store.undo();
  assert.equal(useAppStore.getState().currentHistoryIndex, 2);
  store.setIsProcessing(false);
  store.undo();
  store.pushAudioHistory(state);
  store.redo();
  assert.equal(useAppStore.getState().audioHistory[2], state);
  for (let i = 0; i < 51; i++) store.pushAudioHistory(state);
  assert.equal(useAppStore.getState().audioHistory.length, 50);
  assert.equal(useAppStore.getState().documentId, id);
  store.loadAudioDocument(original);
  assert.notEqual(useAppStore.getState().documentId, id);
});

test('a frequency cut cannot amplify the first or last window through near-zero normalization', async () => {
  for (const length of [79, 5001, H * 259 + 1, H * 261 + 333, 4 * rate]) {
    const sine = Float32Array.from({ length }, (_, i) => .4 * Math.sin(2 * Math.PI * i * 500 / rate));
    const pcm = PcmAudio.fromChannels([sine], rate);
    const original = { ...await processAudioToSpectrogram(pcm), sourceFileName: 'test.wav' };
    for (const hardness of [0, 100]) {
      const band = { ...box(0, 1), startY: .7, endY: .97, type: 'frequency' as const };
      const result = await editAudio(original, { selections: [band], channelStrategy: 'all', gainDb: -18, hardness });
      assert.equal(result.clippedSamples, 0);
      assert.ok(result.audioBuffer.read(0).every(x => Math.abs(x) < .48));
      assert.deepEqual(result.spectrogram, (await processAudioToSpectrogram(result.audioBuffer)).spectrogram);
    }
  }
});
