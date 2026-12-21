import type { Texture } from './roomTexture';
import type { JobProgress } from '../dsp/pool';
import { renderPages } from '../dsp/renderPages';
import type { AppState, SelectionArea } from '../../store';
import type { SampleSpan } from '../dsp/audition';
import { selectionSpans, complementSpans } from '../dsp/playbackLoop';
import { PAGE_SIZE, PcmAudio } from '../dsp/pcm';
import { yieldToBrowser } from '../dsp/yield';

export type AmbienceMatch = {
  kind: 'ambience';
  source: number;
  target: number;
  selection: boolean;
  threshold: number;
  mode: 'static' | 'dynamic';
  movement: number;
  randomness: number;
  gain: number;
  seed: number;
};

export const defaultMatch: AmbienceMatch = {
  kind: 'ambience',
  source: -1,
  target: -1,
  selection: false,
  threshold: -30,
  mode: 'static',
  movement: 75,
  randomness: 50,
  gain: 0,
  seed: 1,
};

// The pair belongs to this open tool. Settings in history store only IDs
// and numbers. Neither the source samples nor a previous preview are retained.
export function matchPair(s: AppState) {
  const effect = s.trackTools.ambience,
    active = s.activeRecording;
  const other = s.recordings.find((r) => r.id !== active)?.id ?? -1;
  if (
    (active === effect.source || active === effect.target) &&
    effect.source !== effect.target &&
    s.recordings.some((r) => r.id === effect.target) &&
    s.recordings.some((r) => r.id === effect.source)
  )
    return effect;
  return { ...effect, source: active, target: other, selection: !!s.selections.length };
}

export function matchDocument(s: AppState, id: number) {
  const doc = s.activeRecording === id ? s : s.recordings.find((r) => r.id === id)?.parked;
  return doc?.audioHistory[doc.currentHistoryIndex] ? doc : undefined;
}

export function sourceTimes(length: number, selections: SelectionArea[] | null, inverted: boolean) {
  if (selections === null) return [{ start: 0, end: length }];
  const chosen = selectionSpans(selections, length);
  return chosen.length && inverted ? complementSpans(chosen, length) : chosen;
}

// Match the frequency resolution across sample rates. A noise profile is
// integrated onto the destination's bin grid before synthesis.
export const textureSize = (rate: number) => 2 ** Math.round(Math.log2(rate * 0.17));
export type RoomInput = {
  planes: Float32Array[];
  offsets: number[];
  size: number;
  rate: number;
  threshold: number;
  targetRate: number;
  targetChannels: number;
};

export const noBackground =
  'No usable background below the threshold. Raise it or select a quieter passage with some room sound.';

// Scan all selected times with jittered samples so a short pause in a long
// recording can contribute. The worker validates the actual level of each
// full-resolution window, including short sounds missed by this first pass.
export async function roomInput(
  audio: PcmAudio,
  times: SampleSpan[],
  threshold: number,
  target: Pick<PcmAudio, 'sampleRate' | 'numberOfChannels'>,
  signal: AbortSignal,
): Promise<RoomInput> {
  const rate = audio.sampleRate;
  const max = times.reduce((n, r) => Math.max(n, r.end - r.start), 0);
  if (max < rate * 0.06) throw Error('Select at least 60 ms of background in the source recording.');
  const size = Math.min(textureSize(rate), 2 ** Math.floor(Math.log2(max)));
  const step = Math.max(1, Math.floor(rate / 3500));
  const limit = 10 ** ((threshold + 3) / 10);
  const channels = Math.min(2, audio.numberOfChannels);
  const candidates: number[] = [];
  let deadline = performance.now() + 4,
    random = 8317;
  signal.throwIfAborted();
  for (const { start, end } of times) {
    for (let from = start; from + size <= end; from += size / 2) {
      let loudest = 0;
      for (let c = 0; c < channels; c++) {
        const plane = audio.planes[c];
        let power = 0,
          count = 0;
        for (let j = from; j < from + size; j += step) {
          random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
          const i = Math.min(from + size - 1, j + Math.floor((random / 4294967296) * step));
          const x = plane[Math.floor(i / PAGE_SIZE)][i % PAGE_SIZE];
          power += x * x;
          count++;
        }
        loudest = Math.max(loudest, power / count);
      }
      if (loudest > 1e-13 && loudest <= limit) candidates.push(from);
      if (performance.now() > deadline) {
        await yieldToBrowser();
        signal.throwIfAborted();
        deadline = performance.now() + 4;
      }
    }
  }
  if (!candidates.length) throw Error(noBackground);
  // Cap copies and FFT storage even for long, high-rate material. Stratify
  // over time rather than accepting only the opening seconds.
  const count = Math.min(candidates.length, 96, Math.floor(786432 / size));
  const offsets = Array.from(
    { length: count },
    (_, j) => candidates[Math.floor(((j + 0.5) * candidates.length) / count)],
  );
  const planes = Array.from({ length: channels }, () => new Float32Array(count * size));
  for (let j = 0; j < count; j++) {
    for (let c = 0; c < channels; c++) audio.copyTo(planes[c], j * size, c, offsets[j], size);
    if (performance.now() > deadline) {
      await yieldToBrowser();
      signal.throwIfAborted();
      deadline = performance.now() + 4;
    }
  }
  return {
    planes,
    offsets,
    size,
    rate,
    threshold,
    targetRate: target.sampleRate,
    targetChannels: target.numberOfChannels,
  };
}

export async function prepareTexture(
  audio: PcmAudio,
  times: SampleSpan[],
  threshold: number,
  target: Pick<PcmAudio, 'sampleRate' | 'numberOfChannels'>,
  { signal, update }: JobProgress,
) {
  const input = await roomInput(audio, times, threshold, target, signal);
  signal.throwIfAborted();
  const worker = new Worker(new URL('./roomTexture.worker.ts', import.meta.url), { type: 'module' });
  let abort: () => void;
  try {
    return await new Promise<Texture>((resolve, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
      worker.onerror = worker.onmessageerror = () =>
        reject(Error('Could not start the background analyzer. Reopen the tool to try again.'));
      worker.onmessage = ({ data }) => {
        if (data.progress !== undefined) update(data.progress);
        else if (data.error) reject(Error(data.error));
        else resolve(data.texture);
      };
      worker.postMessage(
        input,
        input.planes.map((p) => p.buffer),
      );
    });
  } finally {
    signal.removeEventListener('abort', abort);
    worker.terminate();
  }
}

function random(index: number) {
  let n = Math.imul(index ^ (index >>> 16), 0x7feb352d);
  n = Math.imul(n ^ (n >>> 15), 0x846ca68b);
  return (n ^ (n >>> 16)) >>> 0;
}

export const motion = (effect: AmbienceMatch) => (effect.mode === 'dynamic' ? effect.movement / 100 : 0);

// Each half-overlapped grain is addressed by *absolute* destination time.
// Random seeks, loop passes, A/B switches and Apply all read the same sound.
// The sine windows sum to unity in power. A shared offset keeps stereo intact.
export function matchMix(audio: PcmAudio, texture: Texture, effect: AmbienceMatch) {
  const { size, count, fixed, changing, tones } = texture;
  const gain = 10 ** (effect.gain / 20);
  const mix = motion(effect);
  const a = gain * Math.sqrt(1 - mix),
    b = gain * Math.sqrt(mix);
  const hop = size / 2;
  const window = Float32Array.from({ length: size }, (_, i) => Math.sin((Math.PI * i) / size));
  const seed = Math.imul(effect.seed, 10973);
  const read = (from: number, length: number, solo = false) => {
    const out = audio.planes.map((_, c) => (solo ? new Float32Array(length) : audio.read(c, from, length)));
    for (let grain = Math.floor(from / hop) - 1; grain * hop < from + length; grain++) {
      const pos = grain * hop - from;
      const index = seed + 4 * grain;
      const f = random(index) % count;
      const d =
        random(index + 1) / 4294967296 < effect.randomness / 100 ? random(index + 2) % count : (grain + count) % count;
      const shift = random(index + 3) & (size - 1);
      const lo = Math.max(0, -pos),
        hi = Math.min(size, length - pos);
      for (let c = 0; c < out.length; c++) {
        const y = out[c],
          dry = fixed[c % fixed.length],
          wet = changing[c % changing.length];
        for (let j = lo; j < hi; j++) {
          const k = (j + shift) & (size - 1);
          y[pos + j] += window[j] * (a * dry[f * size + k] + b * wet[d * size + k]);
        }
      }
    }
    for (let i = 0; i < tones.length; i++) {
      const tone = tones[i],
        omega = (tone.hz * 2 * Math.PI) / audio.sampleRate;
      const delta = 2 * Math.cos(omega);
      for (let c = 0; c < out.length; c++) {
        const y = out[c];
        const amp =
          gain * (out.length === 1 ? Math.hypot(tone.left, tone.right) * Math.SQRT1_2 : c % 2 ? tone.right : tone.left);
        const phase = from * omega + (c % 2 ? tone.phase : 0) + (random(seed + 187 * i) * 2 * Math.PI) / 4294967296;
        let x = amp * Math.cos(phase - omega),
          next = amp * Math.cos(phase);
        for (let j = 0; j < length; j++) {
          y[j] += next;
          const v = delta * next - x;
          x = next;
          next = v;
        }
      }
    }
    return out;
  };
  return {
    preview: (solo = false) =>
      PcmAudio.stream(audio.sampleRate, audio.numberOfChannels, audio.length, PAGE_SIZE, (from, n) =>
        read(from, n, solo),
      ),
    render: ({ signal, update }: JobProgress) => renderPages(audio, read, signal, update, undefined, audio.sourcePeaks),
  };
}
