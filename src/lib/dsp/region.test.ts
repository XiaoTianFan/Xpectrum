import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { useAppStore, type SelectionArea } from '../../store';
import { remapRows } from '../regionStamp';
import { frequencyToNormalized, normalizedToFrequency } from '../spectrogramView';
import { processAudioToSpectrogram } from '../audioEngine';
import { mapTime } from '../processors/warp';
import { beginPlacement, commitPlacement, jump, position, travelPlacement, usePlacement } from '../placement';
import { dragPlacement } from '../regionDrag';
import { javascriptKernel, wasmKernel, WINDOW_SIZE } from './kernel';
import { PAGE_SIZE, PcmAudio } from './pcm';
import { extent, place, region, type Placement, type PickMode } from './region';
import { renderRegion } from './regionRender';
import { PlaybackLoop } from './playbackLoop';

const rate = 48000;
const bytes = await readFile(new URL('./kernel.wasm', import.meta.url));
const wasm = wasmKernel((await WebAssembly.instantiate(bytes)).instance);
const js = javascriptKernel();
const area = (startX: number, endX: number, type: SelectionArea['type'] = 'time'): SelectionArea => ({
  id: '1',
  startX,
  endX,
  startY: frequencyToNormalized(1250, rate),
  endY: frequencyToNormalized(250, rate),
  type,
});
const pick = (audio: PcmAudio, shapes: SelectionArea[], mode: PickMode = 'copy'): Placement => ({
  clip: region(audio, shapes),
  mode,
  offset: 0,
  bins: 0,
});

test('time edits copy exact samples, preserve gaps, allow overs and do not ripple the original', async () => {
  const pcm = PcmAudio.fromChannels([Float32Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])], rate);
  const p = pick(pcm, [area(0.1, 0.3), area(0.4, 0.5)]);
  const read = async (mode: PickMode, offset: number, replace = false) =>
    Array.from((await renderRegion(place({ ...p, mode }, offset, 0), replace ? 'replace' : 'paste')).read(0));
  assert.deepEqual(await read('copy', 4), [1, 2, 3, 4, 5, 8, 10, 8, 14, 10]);
  assert.deepEqual(await read('copy', 4, true), [1, 2, 3, 4, 5, 2, 3, 8, 5, 10]);
  assert.deepEqual(await read('move', 1, true), [1, 0, 2, 3, 0, 5, 7, 8, 9, 10]);
  assert.deepEqual(await read('move', -1), [3, 3, 0, 9, 0, 6, 7, 8, 9, 10]);
  assert.deepEqual(await read('copy', 10), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 0, 2, 3, 0, 5]);
  assert.deepEqual(await read('move', -6), [2, 3, 0, 5, 0, 1, 0, 0, 4, 0, 6, 7, 8, 9, 10]);
  assert.deepEqual(Array.from(pcm.read(0)), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
});

test('waveform uses the time projection and vertical moves never discard frequencies', () => {
  const pcm = PcmAudio.fromChannels([new Float32Array(1000)], rate);
  const brush: SelectionArea = {
    ...area(0.2, 0.5, 'brush'),
    brushSizeXNorm: 0.04,
    brushSizeYNorm: 0.02,
    points: [
      { x: 0.2, y: 0.7 },
      { x: 0.8, y: 0.4 },
      { x: 0.5, y: 0.6 },
    ],
  };
  const p = pick(pcm, [brush]);
  assert.ok(place(p, 10, 1000).bins > 0);
  assert.ok(place(p, 10, -1000).bins < 0);
  const clip = region(pcm, [brush], false, true);
  assert.deepEqual(clip.spans, [{ start: 180, end: 820 }]);
  assert.equal(place({ ...p, clip }, 10, 100).bins, 0);
  assert.equal(place(pick(pcm, [area(0, 0.5)]), 10, -100).bins, 0);
  assert.deepEqual(region(pcm, [area(0.1, 0.8)], true).spans, [
    { start: 0, end: 100 },
    { start: 800, end: 1000 },
  ]);
  assert.equal(region(pcm, [area(0, 1)], true), null);
});

const sin = (hz: number, i: number) => Math.sin((2 * Math.PI * hz * i) / rate);
function checkTone(data: Float32Array, expected: (i: number) => number) {
  let peak = 0;
  for (let j = 0; j < data.length; j++) peak = Math.max(peak, Math.abs(data[j] - expected(j)));
  assert.ok(peak < 0.0005, 'Maximum error ' + peak);
}
for (const [name, kernel] of [
  ['SIMD', wasm],
  ['fallback', js],
] as const) {
  test(
    name + ' shifts an odd number of bins coherently, removes only the target band and keeps stereo phase',
    async () => {
      const bins = 91;
      const shifted = 750 + (bins * rate) / WINDOW_SIZE;
      const x = Float32Array.from(
        { length: 5 * rate },
        (_, i) => 0.3 * sin(750, i) + 0.1 * sin(shifted, i) + 0.2 * sin(7000, i),
      );
      const pcm = PcmAudio.fromChannels([x, x.map((v) => -v)], rate);
      const offset = 2 * rate + 29;
      const p = place(pick(pcm, [area(0.05, 0.43, 'rectangle')], 'move'), offset, bins);
      const result = await renderRegion(p, 'replace', kernel);
      const left = rate / 2;
      for (const c of [0, 1]) {
        const sign = c === 0 ? 1 : -1;
        checkTone(result.read(c, left, rate), (j) => sign * (0.1 * sin(shifted, left + j) + 0.2 * sin(7000, left + j)));
        checkTone(
          result.read(c, left + offset, rate),
          (j) =>
            sign *
            (0.3 * sin(shifted, left + j) + 0.3 * sin(750, left + offset + j) + 0.2 * sin(7000, left + offset + j)),
        );
      }
      assert.equal(result.planes[0].at(-1), pcm.planes[0].at(-1));
      assert.deepEqual(result.read(0, 0, p.clip.start), x.slice(0, p.clip.start));
    },
  );
  test(name + ' matches Solo at the first and last samples and across unaligned page boundaries', async () => {
    const pcm = PcmAudio.fromChannels(
      [Float32Array.from({ length: PAGE_SIZE * 3 + 123 }, (_, i) => Math.cos(i * 0.08) * 0.3)],
      rate,
    );
    for (const a of [area(0, 1, 'frequency'), area(0.222, 1, 'rectangle'), area(0, 0.003, 'rectangle')]) {
      const p = place(pick(pcm, [a]), pcm.length, 0);
      const result = await renderRegion(p, 'paste', kernel);
      const solo = new PlaybackLoop(pcm, [a], 'solo', false);
      await solo.prepare();
      const reference = solo.read(0, 0, solo.length);
      checkTone(result.read(0, extent(p).start), (j) => reference[j]);
    }
  });
}

test('commit creates one reversible edit, updates the right tiles, and shifts the movie clock only on prepend', async () => {
  const pcm = PcmAudio.fromChannels([Float32Array.from({ length: rate * 7 }, (_, i) => 0.8 * sin(330, i))], rate);
  const initial = { ...(await processAudioToSpectrogram(pcm)), sourceFileName: 'test.wav' };
  const s = useAppStore.getState();
  s.loadAudioDocument(initial);
  s.replaceSelections(area(0.05, 0.09));
  beginPlacement('copy');
  const origin = usePlacement.getState().draft;
  // Live pointer-moves update the draft. Only release records the drag.
  usePlacement.setState({ draft: place(origin, rate, 0) });
  position(usePlacement.getState().draft, origin);
  jump('after');
  travelPlacement(-1);
  assert.equal(usePlacement.getState().draft.offset, rate);
  travelPlacement(-1);
  assert.equal(usePlacement.getState().draft, origin);
  travelPlacement(1);
  assert.equal(usePlacement.getState().draft.offset, rate);
  assert.equal(await commitPlacement('paste'), true);
  const read = () => {
    const state = useAppStore.getState();
    return state.audioHistory[state.currentHistoryIndex];
  };
  const changed = read();
  assert.deepEqual(changed.spectrogram, (await processAudioToSpectrogram(changed.audioBuffer)).spectrogram);
  assert.equal(changed.spectrogram.tiles.at(-1), initial.spectrogram.tiles.at(-1));
  s.replaceSelections(area(0.25, 0.5));
  beginPlacement('move');
  jump('before');
  assert.equal(await commitPlacement('replace'), true);
  const extended = read();
  assert.equal(extended.duration, 8.75);
  assert.equal(mapTime(extended.timeMap, 2, true), 0.25);
  s.undo();
  assert.equal(read(), changed);
  assert.equal(useAppStore.getState().playheadProgress, 0);
  assert.deepEqual(useAppStore.getState().selections, [area(0.25, 0.5)]);
  s.undo(); // the second selection
  assert.equal(read(), changed);
  assert.deepEqual(useAppStore.getState().selections, []);
  s.undo(); // the first paste
  assert.equal(read(), initial);
  assert.deepEqual(useAppStore.getState().selections, [area(0.05, 0.09)]);
  s.redo();
  s.redo();
  s.redo();
  assert.equal(read(), extended);
  s.replaceSelections(area(0.25, 0.5));
  beginPlacement('copy');
  s.clearSelections();
  assert.equal(usePlacement.getState().draft, null);
  s.closeAll();
});

test('dragging is relative to the zoomed timeline and the grabbed stereo pane', () => {
  const pcm = PcmAudio.fromChannels([new Float32Array(rate), new Float32Array(rate)], rate);
  const p = pick(pcm, [area(0.4, 0.5, 'rectangle')]);
  for (const pane of [0, 1]) {
    const y = (hz: number) => (pane + frequencyToNormalized(hz, rate)) / 2;
    const left = { x: 0.15, y: y(750) };
    const right = { x: 0.65, y: y(750 + p.clip.step * 13) };
    const drag = dragPlacement(p, left, right, 0.25, 0.5, false);
    assert.equal(drag.offset, rate / 4);
    assert.equal(drag.bins, 13);
    assert.equal(dragPlacement(drag, right, left, 0.25, 0.5, false).bins, 0);
    const tap = dragPlacement(p, right, right, 0.25, 0.5, true);
    assert.equal(tap.offset, rate / 8);
  }
  const time = pick(pcm, [area(0.3, 0.8)]);
  const moved = dragPlacement(time, { x: 0.5, y: 0.8 }, { x: -0.25, y: 0 }, 0, 1, false);
  assert.equal(moved.bins, 0);
  assert.equal(extent(moved).before, 0.45 * rate);
  const all = region(pcm, [{ ...area(0.3, 0.8, 'frequency'), startY: 1, endY: 0 }]);
  assert.equal(all.full, true);
  assert.deepEqual(all.spans, [{ start: 0, end: pcm.length }]);
});

test('a downward bin shift preserves phase, and mixed time selections cut all samples exactly', async () => {
  const x = Float32Array.from({ length: 3 * rate }, (_, i) => 0.3 * sin(750, i) + 0.1 * sin(6200, i));
  const pcm = PcmAudio.fromChannels([x], rate);
  const shape = area(0.1, 0.45, 'rectangle');
  const p = place(pick(pcm, [shape]), pcm.length, -9);
  const shifted = await renderRegion(p, 'paste', wasm);
  const at = rate / 2;
  checkTone(shifted.read(0, pcm.length + at, rate / 2), (j) => 0.3 * sin(750 - (9 * rate) / WINDOW_SIZE, at + j));
  const mixed = place(pick(pcm, [shape, area(0.71, 0.83)], 'move'), pcm.length, 7);
  assert.equal(mixed.bins, 0);
  const moved = await renderRegion(mixed, 'replace', js);
  const { start, end } = mixed.clip.whole[0];
  assert.deepEqual(moved.read(0, start, end - start), new Float32Array(end - start));
  assert.deepEqual(moved.read(0, start + pcm.length, end - start), x.slice(start, end));
  assert.equal(moved.read(0, end, 1)[0], x[end]);
});

test('inverted spectral copy matches Invert, including the samples just outside the shape', async () => {
  const x = Float32Array.from({ length: rate }, (_, i) => 0.3 * sin(750, i) + 0.15 * sin(1400, i));
  const pcm = PcmAudio.fromChannels([x], rate);
  const shape = area(0.27, 0.75, 'rectangle');
  const clip = region(pcm, [shape], true);
  const result = await renderRegion({ clip, mode: 'copy', offset: rate, bins: 0 }, 'replace', wasm);
  const invert = new PlaybackLoop(pcm, [shape], 'invert', false);
  await invert.prepare();
  const reference = invert.read(0, 0, rate);
  checkTone(result.read(0, rate), (j) => reference[j]);
});

test('repeat paste uses the original samples at the new playhead and expires on a document switch', async () => {
  const pcm = PcmAudio.fromChannels([Float32Array.from({ length: rate }, (_, i) => i / rate)], rate);
  const initial = { ...(await processAudioToSpectrogram(pcm)), sourceFileName: 'other.wav' };
  const s = useAppStore.getState();
  s.loadAudioDocument(initial);
  s.replaceSelections(area(0.1, 0.2));
  beginPlacement('move');
  s.setPlayheadProgress(40);
  jump('cursor');
  assert.equal(await commitPlacement('replace'), true);
  s.setPlayheadProgress(70);
  assert.equal(await commitPlacement('paste', true), true);
  const current = useAppStore.getState();
  const x = current.audioHistory[current.currentHistoryIndex].audioBuffer.read(0);
  assert.equal(x[7200], 0);
  assert.equal(x[21600], Math.fround(0.15));
  assert.equal(x[36000], Math.fround(0.9));
  s.closeAll();
  s.loadAudioDocument(initial);
  assert.equal(await commitPlacement('paste', true), false);
  s.closeAll();
});

test('cached preview matches the mel-axis shift for both channels and clears previous pixels', () => {
  const width = 7, pane = 183;
  const pixels = Uint32Array.from({length:2*pane*width},(_,i)=>i+1);
  const draw = remapRows(pixels,width,2*pane,rate,2);
  for(const shift of [0, 375, 375, 6400, -400, -15000, 0]){
    const out = draw(shift);
    for(let i=0;i<out.length;i++){
      const y = Math.floor(i/width) % pane;
      const hz = normalizedToFrequency((y+.5)/pane,rate)-shift;
      const row = Math.floor(frequencyToNormalized(hz,rate)*pane);
      assert.equal(out[i],hz<0 || hz>=rate/2 ? 0 : pixels[i+(row-y)*width]);
    }
  }
});
