import type { AudioHistoryState } from '../../store';
import type { Spectrogram, SpectrumTile } from '../audioEngine';
import { BINS, HOP_SIZE, WINDOW_SIZE, loadKernel, type Kernel } from '../dsp/kernel';
import { frequencyToNormalized } from '../spectrogramView';

const cache = new WeakMap<Spectrogram, Float64Array>();
const tiles = new WeakMap<SpectrumTile, Float64Array>();
const lower = new WeakMap<Spectrogram, { bins: Float64Array; step: number }>();
// Tiles store the upper 16 bits of positive FFT power with the sign omitted.
let unpack: Float32Array;
// Tile identity survives partial edits. Reuse unchanged power sums when
// matching a new edit and allow old histories to be garbage collected.
function* cumulative(s: Spectrogram) {
  if (cache.has(s)) return;
  if (!unpack) {
    unpack = new Float32Array(65536);
    const bits = new Uint32Array(unpack.buffer);
    for (let j = 0; j < bits.length; j++) bits[j] = j << 15;
  }
  const h = BINS / s.channels;
  const out = new Float64Array(h);
  for (const tile of s.tiles) {
    let rows = tiles.get(tile);
    if (!rows) {
      rows = new Float64Array(h);
      const { levels } = tile;
      for (let base = 0; base < levels.length; base += h)
        for (let y = 0; y < h; y++) rows[y] += unpack[levels[base + y]];
      tiles.set(tile, rows);
    }
    for (let y = 0; y < h; y++) out[y] += rows[y];
    yield;
  }
  cache.set(s, out);
}

function* bass(audio: AudioHistoryState, kernel: Kernel) {
  const x = audio.audioBuffer,
    rate = audio.sampleRate;
  const d = Math.max(1, Math.round(rate / 7100)),
    step = rate / (d * WINDOW_SIZE);
  const count = Math.ceil(780 / step),
    bins = new Float64Array(count);
  // A four-stride Blackman low-pass suppresses images of the treble
  // before decimation. Account for its droop when accumulating power.
  const half = 2 * d;
  const weight = Float64Array.from({ length: 2 * half + 1 }, (_, j) => {
    const t = (Math.PI * (j - half)) / half;
    return (0.42 + 0.5 * Math.cos(t) + 0.08 * Math.cos(2 * t)) / (half * 0.84);
  });
  const batch = 32;
  const frames = Math.ceil(x.length / d / HOP_SIZE) + 3;
  const scratch = new Float32Array((batch + 3) * HOP_SIZE * d + 2 * half);
  for (let c = 0; c < x.numberOfChannels; c++)
    for (let start = 0; start < frames; start += batch) {
      const n = Math.min(batch, frames - start);
      const from = (start - 3) * HOP_SIZE * d - half;
      const a = Math.max(0, from),
        b = Math.min(x.length, from + scratch.length);
      if (from < 0 || from + scratch.length > x.length) scratch.fill(0);
      x.copyTo(scratch, a - from, c, a, b - a);
      for (let i = 0; i < (n + 3) * HOP_SIZE; i++) {
        const center = i * d + half;
        let v = scratch[center] * weight[half];
        for (let j = 1; j < half; j++)
          v += (scratch[center - j] + scratch[center + j]) * weight[half - j];
        kernel.input[i] = v;
      }
      kernel.readBand(n, count);
      const z = kernel.output;
      for (let f = 0; f < n; f++)
        for (let k = 0; k < count; k++) {
          const j = f * count * 2 + k;
          bins[k] += z[j] * z[j] + z[j + count] * z[j + count];
        }
      yield;
    }
  // Match the full-rate grid's energy density: a narrower bin and a
  // lower frame rate each contribute one factor of the decimation.
  for (let i = 0; i < count; i++) {
    let g = 0;
    for (let j = 0; j < weight.length; j++) g += weight[j] * Math.cos((2 * Math.PI * step * i * (j - half)) / rate);
    bins[i] *= (d / g) ** 2;
  }
  lower.set(audio.spectrogram, { bins, step });
}
export async function prepareEQ(tracks: AudioHistoryState[], signal: AbortSignal, fft?: Kernel) {
  signal.throwIfAborted();
  let tick = performance.now();
  for (const track of tracks) {
    if (lower.has(track.spectrogram)) continue;
    fft ??= await loadKernel();
    signal.throwIfAborted();
    for (const steps of [cumulative(track.spectrogram), bass(track, fft)])
      for (const _ of steps) {
        if (performance.now() - tick > 6) {
          await new Promise((resolve) => setTimeout(resolve, 0));
          signal.throwIfAborted();
          tick = performance.now();
        }
      }
  }
}
export function profile(audio: AudioHistoryState, hz: number[]) {
  const s = audio.spectrogram;
  // Display-only snapshots can be matched without PCM. The editor
  // primes this cache cooperatively before fitting.
  if (!cache.has(s)) Array.from(cumulative(s));
  const rows = cache.get(s),
    lo = lower.get(s);
  const row = (f: number) => Math.round(frequencyToNormalized(f, audio.sampleRate) * (rows.length - 1));
  const values = hz.map((f) => {
    const a = row(f * 1.078),
      b = row(f / 1.078);
    let sum = 0;
    for (let i = a; i <= b; i++) sum += rows[i];
    const top = sum / (b - a + 1);
    if (!lo || f >= 680) return top;
    const j = f / lo.step;
    let total = 0,
      weight = 0;
    for (let k = Math.max(0, Math.floor(j * 0.88)); k <= Math.min(lo.bins.length - 1, Math.ceil(j * 1.12)); k++) {
      const w = Math.exp(-0.5 * ((k - j) / (0.044 * j)) ** 2);
      total += lo.bins[k] * w;
      weight += w;
    }
    const mix = Math.max(0, (f - 460) / 220);
    return ((1 - mix) * total) / weight + mix * top;
  });
  const peak = Math.max(...values);
  if (!peak) throw new Error('Both recordings need audible content to match.');
  return values.map((v) => 10 * Math.log10(Math.max(v / peak, 1e-9)));
}
