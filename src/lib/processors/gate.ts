import type { Mark } from './changes';
import { PAGE_SIZE, type PcmAudio } from '../dsp/pcm';

export type NoiseGate = {
  kind: 'gate';
  threshold: number;
  attack: number;
  release: number;
  hold: number;
  depth: number;
  mute: boolean;
  trim?: boolean;
  minGap?: number;
};
export const defaultGate: NoiseGate = {
  kind: 'gate',
  threshold: -45,
  attack: 8,
  release: 160,
  hold: 50,
  depth: 24,
  mute: false,
  trim: false,
  minGap: 80,
};
export type GateTrace = {
  step: number;
  gain: Float32Array;
  seconds: number;
  floor: number;
  cuts: { start: number; end: number }[];
};
export type Detector = {
  peaks: Float32Array;
  step: number;
  rate: number;
  length: number;
  level?: (i: number) => number;
};

export function detector(rate: number, length: number): Detector {
  const step = Math.max(1, Math.round(rate / 1000));
  return { peaks: new Float32Array(Math.ceil(length / step)), step, rate, length };
}

// One linked peak detector avoids moving the stereo image on quiet passages.
export function detect({ peaks, step }: Detector, samples: Float32Array, offset = 0) {
  for (let i = 0; i < samples.length; ) {
    const bin = Math.floor((offset + i) / step);
    const end = Math.min(samples.length, (bin + 1) * step - offset);
    let peak = peaks[bin];
    for (; i < end; i++) peak = Math.max(peak, Math.abs(samples[i]));
    peaks[bin] = peak;
  }
}

const cache = new WeakMap<PcmAudio, Detector>();
export async function gateDetector(audio: PcmAudio, signal: AbortSignal) {
  const previous = cache.get(audio);
  if (previous) return previous;
  const result = detector(audio.sampleRate, audio.length);
  let deadline = performance.now() + 5;
  for (const channel of audio.planes) {
    let offset = 0;
    for (const page of channel) {
      signal.throwIfAborted();
      detect(result, page, offset);
      offset += page.length;
      if (performance.now() >= deadline) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        deadline = performance.now() + 5;
      }
    }
  }
  // Resolve only the boundary bins against the paged source. A threshold
  // change can reuse the peak index without another scan of the audio.
  result.level = (i) => {
    const page = Math.floor(i / PAGE_SIZE),
      j = i % PAGE_SIZE;
    let peak = 0;
    for (const channel of audio.planes) peak = Math.max(peak, Math.abs(channel[page][j]));
    return peak;
  };
  cache.set(audio, result);
  return result;
}

// Use bins to identify contiguous passages, then locate their first and
// last threshold crossings at sample precision. This avoids gating every
// zero crossing. Times never accumulate bin rounding drift at 44.1 kHz.
export function gateTrace(
  { peaks, step, rate, length, level }: Detector,
  gate: NoiseGate,
  planes?: Float32Array[],
  mark?: Mark,
): GateTrace {
  const threshold = 10 ** (gate.threshold / 20);
  const floor = gate.mute || gate.trim ? 0 : 10 ** (-gate.depth / 20);
  const samples = (ms: number) => Math.round((rate * ms) / 1000);
  const hold = samples(gate.hold),
    attack = samples(gate.attack),
    release = samples(gate.release);
  const minGap = Math.max(1, samples(gate.minGap ?? 80));
  const cuts: GateTrace['cuts'] = [];
  const gain = new Float32Array(peaks.length).fill(1);
  let affected = 0,
    previous = 0;

  function gap(next: number) {
    const close = previous ? previous + hold : 0;
    if (close >= next) return;
    const fall = previous ? release : 0;
    const rise = next < length ? attack : 0;
    const start = close + fall,
      end = next - rise;
    if (gate.trim) {
      // Do not attenuate short pauses retained by the minimum-gap control.
      if (end - start < minGap) return;
      cuts.push({ start, end });
      affected += end - start;
    } else if (floor < 1) affected += next - close - (fall ? 1 : 0);

    // Keep the more open of two overlapping ramps on a quick retrigger.
    const at = (i: number) => {
      const down = i < start ? (i - close) / fall : 1;
      const up = i > end ? (next - i) / rise : 1;
      const d = Math.min(down, up);
      return d === 1 ? floor : floor + (1 - floor) * (0.5 + 0.5 * Math.cos(Math.PI * d));
    };
    for (let j = Math.ceil(close / step); j * step < next; j++) gain[j] = at(j * step);
    if (!planes) return;
    mark?.(close, next);
    for (let j = close; j < next; j++) {
      if (j === start && end > start && !floor) {
        for (const x of planes) x.fill(0, j, end);
        j = end - 1;
        continue;
      }
      const value = at(j);
      for (let c = 0; c < planes.length; c++) planes[c][j] *= value;
    }
  }

  for (let b = 0; b < peaks.length; ) {
    if (peaks[b] < threshold) {
      b++;
      continue;
    }
    let first = b * step;
    while (b < peaks.length && peaks[b] >= threshold) b++;
    let last = Math.min(length, b * step);
    if (level) {
      while (first < last && level(first) < threshold) first++;
      while (last > first && level(last - 1) < threshold) last--;
    }
    gap(first);
    previous = last;
  }
  gap(length);
  return { step, gain, cuts, floor, seconds: affected / rate };
}

export function applyGate(planes: Float32Array[], rate: number, gate: NoiseGate, mark?: Mark) {
  const levels = detector(rate, planes[0].length);
  for (const channel of planes) detect(levels, channel);
  levels.level = (i) => {
    let peak = 0;
    for (const x of planes) peak = Math.max(peak, Math.abs(x[i]));
    return peak;
  };
  return gateTrace(levels, gate, planes, mark);
}
