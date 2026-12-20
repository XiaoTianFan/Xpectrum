import { renderPages } from '../dsp/renderPages';
import { PAGE_SIZE, PcmAudio } from '../dsp/pcm';

// All networks use the same source order. Store three estimates and define
// Other as their exact complement in the original, full-rate recording.
// The mixer therefore preserves timing, DC and out-of-model bandwidth.
export const parts = ['Drums', 'Bass', 'Other', 'Vocals'] as const;
export const displayOrder = [3, 0, 1, 2];
export const estimated = [0, 1, 3];
export type StemModel = 'lite' | 'umx' | 'scnet';
// Include desktop-mode iPads, where a trackpad can be the primary pointer.
export function touchDevice() {
  const nav = globalThis.navigator;
  return (
    !!globalThis.matchMedia?.('(pointer: coarse)').matches || (nav?.maxTouchPoints > 1 && nav.platform === 'MacIntel')
  );
}
type Device = {
  hardwareConcurrency?: number;
  deviceMemory?: number;
  connection?: { saveData?: boolean; effectiveType?: string; downlink?: number };
};
export function preferredModel(device: Device, touch: boolean): StemModel {
  const link = device?.connection;
  return touch ||
    device?.hardwareConcurrency <= 2 ||
    device?.deviceMemory <= 2 ||
    link?.saveData ||
    link?.downlink <= 4 ||
    ['slow-2g', '2g', '3g'].includes(link?.effectiveType)
    ? 'lite'
    : 'umx';
}
export const defaultStemModel = preferredModel(globalThis.navigator, touchDevice());
export type StemMix = {
  kind: 'stems';
  model: StemModel;
  gains: number[];
  mute: boolean[];
  solo: boolean[];
};
export const flatMix = (model: StemModel = defaultStemModel): StemMix => ({
  kind: 'stems',
  model,
  gains: parts.map(() => 0),
  mute: parts.map(() => false),
  solo: parts.map(() => false),
});

export type Separation = { model: StemModel; tracks: PcmAudio[] };

export function amplitudes(mix: StemMix) {
  const solo = mix.solo.some(Boolean);
  return mix.gains.map((db, i) => (mix.mute[i] || (solo && !mix.solo[i]) ? 0 : 10 ** (db / 20)));
}

export function mixReader(source: PcmAudio, stems: Separation, gains: number[]) {
  const dry = gains[2];
  // Mix the three differences and the full-rate recording in one pass.
  // Keep the sum in double precision until the final PCM write, especially
  // for Other, where cancellation of much louder estimates is expected.
  const terms = [
    { audio: source, gain: dry },
    ...estimated.map((i, k) => ({ audio: stems.tracks[k], gain: gains[i] - dry })),
  ].filter((t) => t.gain !== 0);
  const [a, b, c, d] = terms.map((t) => t.gain);
  return (start: number, count: number) =>
    source.planes.map((_, channel) => {
      if (terms.length === 1 && a === 1) return terms[0].audio.read(channel, start, count);
      const out = new Float32Array(count);
      if (!terms.length) return out;
      const stop = Math.min(source.length, start + count);
      for (let pos = start; pos < stop; ) {
        const index = Math.floor(pos / PAGE_SIZE);
        const first = pos % PAGE_SIZE,
          n = Math.min(stop - pos, PAGE_SIZE - first),
          offset = pos - start;
        const page = (k: number) => {
          const { audio } = terms[k];
          return audio.streaming ? audio.read(channel, index * PAGE_SIZE, first + n) : audio.planes[channel][index];
        };
        // Branch once per page, outside the sample loop. Solo and a
        // single fader move need only one or two planes respectively.
        const x = page(0),
          y = terms.length > 1 ? page(1) : null;
        const z = terms.length > 2 ? page(2) : null,
          w = terms.length > 3 ? page(3) : null;
        if (w) {
          for (let j = 0; j < n; j++) {
            const k = first + j;
            out[offset + j] = x[k] * a + y[k] * b + z[k] * c + w[k] * d;
          }
        } else if (z) {
          for (let j = 0; j < n; j++) {
            const k = first + j;
            out[offset + j] = x[k] * a + y[k] * b + z[k] * c;
          }
        } else if (y) {
          for (let j = 0; j < n; j++) out[offset + j] = x[first + j] * a + y[first + j] * b;
        } else for (let j = 0; j < n; j++) out[offset + j] = x[first + j] * a;
        pos += n;
      }
      return out;
    });
}

export function previewMix(source: PcmAudio, stems: Separation, mix: StemMix) {
  const gains = amplitudes(mix);
  return PcmAudio.stream(
    source.sampleRate,
    source.numberOfChannels,
    source.length,
    PAGE_SIZE,
    mixReader(source, stems, gains),
  );
}

// Share the original or an isolated estimate for unity renders, including
// generated tabs. History edits use copy-on-write pages.
export async function renderMix(
  source: PcmAudio,
  stems: Separation,
  gains: number[],
  signal: AbortSignal,
  progress: (n: number) => void,
) {
  const single = estimated.findIndex((i) => gains[i] === 1 && gains.every((g, j) => j === i || !g));
  const direct = single >= 0 ? stems.tracks[single] : gains.every((g) => g === 1) ? source : null;
  const read = mixReader(source, stems, gains);
  return renderPages(source, read, signal, progress, direct);
}
