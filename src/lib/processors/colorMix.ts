import { PAGE_SIZE, PcmAudio } from '../dsp/pcm';
import { renderPages } from '../dsp/renderPages';
import { blendColor, wetBudget, type Coloration } from './coloration';
import type { Monitor } from './model';

// Only the current monitor owns this layer. A large wet signal can be
// collected under memory pressure. Neither settings nor history owns it.
export type ColorLayer = {
  source: PcmAudio;
  stages: string;
  wet?: PcmAudio;
  weak?: WeakRef<PcmAudio>;
};

function stages({ saturation, overdrive, exciter, formant }: Coloration) {
  return JSON.stringify([saturation, overdrive, exciter, formant]);
}

export function colorLayer(source: PcmAudio, effect: Coloration, wet: PcmAudio): ColorLayer | undefined {
  const settings = stages(effect);
  if (wet.length * wet.numberOfChannels * 4 <= wetBudget) return { source, stages: settings, wet };
  if (typeof WeakRef !== 'undefined') return { source, stages: settings, weak: new WeakRef(wet) };
}

// Mixing a page never refers to the previously mixed samples. Repeated
// slider moves therefore have the same rounding as a fresh worker pass.
export function colorBlend(source: PcmAudio, effect: Coloration, current: Monitor | null) {
  const layer = current?.kind === 'rendered' && current.color;
  if (!layer || layer.source !== source || layer.stages !== stages(effect)) return;
  const wet = layer.wet ?? layer.weak?.deref();
  if (!wet) return;
  const mix = effect.mix / 100;
  const trim = 10 ** (effect.output / 20);
  const direct = trim === 1 && mix === 1 ? wet : undefined;
  function read(start: number, count: number) {
    const p = start / PAGE_SIZE;
    return source.planes.map((channel, c) => {
      const dry = source.streaming ? source.read(c, start, count) : channel[p];
      const out = new Float32Array(count);
      blendColor(dry, wet.planes[c][p], out, mix, trim);
      return out;
    });
  }
  return {
    layer,
    preview: () => PcmAudio.stream(source.sampleRate, source.numberOfChannels, source.length, PAGE_SIZE, read),
    render: (signal: AbortSignal, progress: (n: number) => void) =>
      renderPages(source, read, signal, progress, direct, source.sourcePeaks),
  };
}
