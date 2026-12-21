import { Recorder, processTakes } from '../src/lib/console/takes';
import { devices } from '../src/lib/console/devices';
import { PAGE_SIZE, sharedPCM } from '../src/lib/dsp/pcm';
import { warmUpDsp } from '../src/lib/audioEngine';

const rate = 48000;
const nop = () => {};
const elapsed = (t0) => performance.now() - t0;
const check = (a, b) => {
  if (a.length !== b.length) throw Error('Length mismatch');
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) throw Error('Different spectra at cell ' + i);
};
async function measure(seconds, shared) {
  const frames = Math.round(seconds * rate);
  const rec = new Recorder(
    {
      targets: [{ name: 'Take', map: '0,1' }],
      monitorMap: '0,1',
      monitorLevel: 0,
      through: false,
      backing: false,
      timed: false,
      origin: 0,
      length: seconds,
      bars: 0,
      bpm: 120,
      beats: 4,
      replace: false,
      crossfade: 0,
    },
    { rate, maxOutput: 2, inputs: 2 },
    devices(),
    shared,
  );
  const pool = rec.reserve();
  let start = performance.now();
  const left = Float32Array.from({ length: PAGE_SIZE }, (_, i) => 0.74 * Math.sin((2 * Math.PI * 997 * i) / rate));
  const right = left.map((x, i) => 0.1 * Math.cos(i * 0.38) - 0.65 * x);
  // Simulate the inter-page time of a recording without waiting in real
  // time. Each full tile can finish before the next 341 ms page arrives.
  for (let first = 0; first < frames; first += PAGE_SIZE) {
    const block = pool.pop(),
      n = Math.min(PAGE_SIZE, frames - first);
    block[0].set(left);
    block[1].set(right);
    if (shared) Atomics.store(rec.take.committed, 0, first + n);
    rec.write(shared ? undefined : block, n);
    const spare = rec.page();
    if (spare) pool.unshift(spare);
    // Wait for in-flight background tiles, not for the final partial tile.
    const take = rec.result()[0];
    if (take.growing) await take.growing.completed(take.audio);
  }
  const during = elapsed(start);
  const takes = rec.result();
  if (takes[0].audio.length !== frames) throw Error('Truncated take');
  const ready = await takes[0].growing?.completed(takes[0].audio);
  if (frames > rate * 10 && !ready?.tiles.length) throw Error('No background analysis');
  const cold = [],
    warm = [];
  const run = async (incremental) => {
    const input = incremental ? takes : takes.map((t) => ({ ...t, growing: undefined }));
    const before = performance.now();
    const [result] = await processTakes(input, nop);
    (incremental ? warm : cold).push(elapsed(before));
    return result.audio.spectrogram;
  };
  for (let i = 0; i < 3; i++) {
    const a = await run(i % 2 === 0),
      b = await run(i % 2 !== 0);
    if (a.frames !== b.frames || a.peakPower !== b.peakPower || a.tiles.length !== b.tiles.length)
      throw Error('Spectrogram mismatch');
    for (let j = 0; j < a.tiles.length; j++) {
      check(a.tiles[j].levels, b.tiles[j].levels);
      check(a.tiles[j].peaks, b.tiles[j].peaks);
    }
  }
  const median = (xs) => xs.sort((a, b) => a - b)[1];
  const full = median(cold),
    post = median(warm);
  return {
    seconds,
    storage: shared ? 'shared' : 'private',
    tilesReady: ready?.tiles.length || 0,
    stagedMs: +during.toFixed(2),
    fullAtStopMs: +full.toFixed(2),
    remainingAtStopMs: +post.toFixed(2),
    stopSpeedup: +(full / post).toFixed(1),
  };
}
window.run = async (seconds) => {
  if (!sharedPCM) throw Error('Expected isolated local server');
  if (!(seconds > 0 && seconds <= 1200)) throw Error('Choose 0 to 1200 seconds');
  warmUpDsp();
  await measure(4, true);
  return [await measure(seconds, true), await measure(seconds, false)];
};
