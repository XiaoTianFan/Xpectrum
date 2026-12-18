import type { AudioHistoryState } from '../../store';
import type { Spectrogram } from '../audioEngine';
import { BINS } from '../dsp/kernel';
import { frequencyToNormalized } from '../spectrogramView';
import { coefficients, magnitude, type Band } from './eq';

const cache = new WeakMap<Spectrogram, Float64Array>();
// Accumulate power, not display colors or dB. Tiles store the upper
// 16 significant bits of the positive IEEE-754 FFT power (sign omitted).
function cumulative(s: Spectrogram) {
  const saved = cache.get(s);
  if (saved) return saved;
  const h = BINS / s.channels;
  const sum = new Float64Array(h);
  const power = new Float32Array(65536),
    bits = new Uint32Array(power.buffer);
  for (let i = 0; i < power.length; i++) bits[i] = i << 15;
  for (const { levels } of s.tiles) {
    for (let base = 0; base < levels.length; base += h) for (let y = 0; y < h; y++) sum[y] += power[levels[base + y]];
  }
  cache.set(s, sum);
  return sum;
}

function profile(audio: AudioHistoryState, hz: number[]) {
  const rows = cumulative(audio.spectrogram);
  const row = (f: number) => Math.round(frequencyToNormalized(f, audio.sampleRate) * (rows.length - 1));
  const values = hz.map((f) => {
    const a = row(f * 1.16),
      b = row(f / 1.16);
    let sum = 0;
    for (let i = a; i <= b; i++) sum += rows[i];
    return sum / (b - a + 1);
  });
  const peak = Math.max(...values);
  if (!peak) throw new Error('Both recordings need audible content to match.');
  return values.map((v) => 10 * Math.log10(Math.max(v / peak, 1e-6)));
}

// Fit eight editable filters to a smoothed, level-compensated target.
// Discount bands with very little shared content to avoid boosting noise.
export function matchEQ(audio: AudioHistoryState, reference: AudioHistoryState) {
  const rate = audio.sampleRate,
    top = Math.min(16000, 0.44 * Math.min(rate, reference.sampleRate));
  const hz = Array.from({ length: 64 }, (_, i) => 45 * (top / 45) ** (i / 63));
  const src = profile(audio, hz),
    ref = profile(reference, hz);
  const weight = src.map((v, i) => Math.max(0.03, Math.min(1, (60 + Math.min(v, ref[i])) / 18)));
  const delta = src.map((v, i) => ref[i] - v);
  const mean = delta.reduce((s, v, i) => s + v * weight[i], 0) / weight.reduce((s, w) => s + w, 0);
  const target = delta.map((d) => Math.max(-12, Math.min(12, d - mean)));
  const bands: Band[] = Array.from({ length: 8 }, (_, i) => ({
    type: i === 0 ? 'lowShelf' : i === 7 ? 'highShelf' : 'bell',
    hz: Math.round(hz[4 + i * 8]),
    q: i === 0 || i === 7 ? 0.71 : 1.12,
    gain: 0,
    enabled: true,
  }));
  function loss() {
    const filters = coefficients({ kind: 'eq', bands, amount: 100, phase: 'low' }, rate);
    return (
      hz.reduce((s, f, i) => s + weight[i] * (20 * Math.log10(magnitude(filters, f, rate)) - target[i]) ** 2, 0) +
      bands.reduce((s, b) => s + 0.18 * b.gain ** 2, 0)
    );
  }
  let best = loss();
  for (const step of [6, 4, 2, 1, 0.5, 0.2])
    for (const b of bands) {
      let winner = b.gain;
      for (const candidate of [winner - step, winner + step]) {
        if (Math.abs(candidate) > 12) continue;
        b.gain = Math.round(candidate * 10) / 10;
        const value = loss();
        if (value < best) {
          winner = b.gain;
          best = value;
        }
      }
      b.gain = winner;
    }
  return bands;
}
