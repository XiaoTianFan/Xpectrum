import type { Effect } from '../processors/model';
import type { SpectrogramTimeView } from '../../store';
import { PAGE_SIZE, type PcmAudio } from '../dsp/pcm';

// The slider and both polarities of the draggable guide share these limits.
export const levelLimits = {
  declip: { min: -18, max: 0, step: 0.01 },
  deess: { min: -65, max: 0, step: 0.5 },
  gate: { min: -96, max: 0, step: 0.1 },
  clipper: { min: -24, max: 0, step: 0.1 },
  normalize: {min:-48,max:0,step:.1},
  streaming: { min: -12, max: 0, step: 0.1 },
  loudness: { min: -12, max: 0, step: 0.1 },
};
export type LevelEffect = Extract<Effect, { kind: keyof typeof levelLimits }>;

export function withLevel(effect: LevelEffect, db: number): LevelEffect {
  if(effect.kind==='normalize')return {...effect,target:db};
  return effect.kind === 'streaming' || effect.kind === 'clipper' || effect.kind === 'loudness'
    ? { ...effect, ceiling: db }
    : { ...effect, threshold: db };
}

// A guide is an amplitude reference on the waveform axis, even when the
// spectrogram is visible. Noise-profile offsets and LUFS have no single y.
export function levelGuide(effect: Effect | null) {
  switch (effect?.kind) {
    case 'declip':
      return { name: 'Clip threshold', db: effect.threshold, unit: 'dBFS' };
    case 'deess':
      return { name: 'Band RMS', db: effect.threshold, unit: 'dBFS' };
    case 'gate':
      return { name: 'Gate threshold', db: effect.threshold, unit: 'dBFS' };
    case 'clipper':
      return { name: 'Ceiling', db: effect.ceiling, unit: effect.truePeak ? 'dBTP' : 'dBFS' };
    case 'normalize':
      return {name:'Target peak',db:effect.target,unit:effect.truePeak?'dBTP':'dBFS'};
    case 'streaming':
      if (effect.policy === 'match') return { name: 'Boost ceiling', db: effect.ceiling, unit: 'dBTP' };
      if (effect.policy === 'limit') return { name: 'Limiter ceiling', db: effect.ceiling, unit: 'dBFS' };
      return null;
    case 'loudness':
      return { name: 'True peak ceiling', db: effect.ceiling, unit: 'dBTP' };
    default:
      return null;
  }
}

const halfScale = 0.47;
export const waveformY = (sample: number, range: number) => 0.5 - halfScale * Math.min(1, Math.max(-1, sample / range));

export function guideDb(y: number, range: number, kind: LevelEffect['kind']) {
  const { min, max, step } = levelLimits[kind];
  const db = 20 * Math.log10((Math.abs(y - 0.5) * range) / halfScale);
  return Number(Math.min(max, Math.max(min, Math.round(db / step) * step)).toFixed(2));
}

export function guideRows(db: number, range: number, paneHeight: number) {
  const y = waveformY(10 ** (db / 20), range);
  // Quiet thresholds can be closer together than the width of one stroke.
  return (1 - 2 * y) * paneHeight < 2 ? [0.5] : [y, 1 - y];
}

// On a small channel pane the value tag on the lower line can cover
// the upper line as well. Pick the nearest of the two symmetric lines
// even if the pointer landed on the tag or the other line's touch area.
export function grabbedRow(rows: number[], y: number) {
  return y < 0.5 ? rows[0] : rows[rows.length - 1];
}

// Keep both ends of a cap from the SAME sample. Comparing the maximum
// before/after independently misses a repair beside a louder unchanged peak.
// Store just two page-local offsets per 128 samples, keyed by the disposable
// preview page. Pan/zoom can reuse this index without retaining old results.
const block = 128;
const cache = new WeakMap<Float32Array, WeakMap<Float32Array, Int16Array>>();

function indexPage(outer: Float32Array, inner: Float32Array) {
  let pages = cache.get(outer);
  if (!pages) {
    pages = new WeakMap();
    cache.set(outer, pages);
  }
  const cached = pages.get(inner);
  if (cached) return cached;
  const index = new Int16Array(2 * Math.floor(outer.length / block)).fill(-1);
  for (let i = 0; i < index.length; i += 2) {
    const start = (i * block) / 2;
    let high = 0,
      low = 0;
    for (let j = start; j < start + block; j++) {
      const v = outer[j];
      if (v > high && v > inner[j]) {
        high = v;
        index[i] = j;
      }
      if (v < low && v < inner[j]) {
        low = v;
        index[i + 1] = j;
      }
    }
  }
  pages.set(inner, index);
  return index;
}

export function* peakEdits(
  source: PcmAudio,
  result: PcmAudio,
  restore: boolean,
  view: SpectrogramTimeView,
  width: number,
) {
  const first = view.startX * source.length;
  const step = ((view.endX - view.startX) * source.length) / width;
  for (let c = 0; c < source.numberOfChannels; c++) {
    for (let x = 0; x < width; x++) {
      const from = Math.min(source.length - 1, Math.floor(first + x * step));
      const end = Math.min(source.length, Math.max(from + 1, Math.floor(first + (x + 1) * step)));
      let high = 0,
        highBase = 0,
        low = 0,
        lowBase = 0;
      for (let i = from; i < end; ) {
        const page = Math.floor(i / PAGE_SIZE);
        const a = source.planes[c][page],
          b = result.planes[c][page];
        const outer = restore ? b : a,
          inner = restore ? a : b;
        const start = i % PAGE_SIZE;
        const stop = Math.min(outer.length, start + end - i);
        let index: Int16Array | undefined;
        for (let j = start; j < stop; ) {
          let up = j,
            down = j;
          if (j % block === 0 && j + block <= stop) {
            index ??= indexPage(outer, inner);
            up = index[(2 * j) / block];
            down = index[(2 * j) / block + 1];
            j += block;
          } else j++;
          if (up >= 0 && outer[up] > high && outer[up] > inner[up]) {
            high = outer[up];
            highBase = inner[up];
          }
          if (down >= 0 && outer[down] < low && outer[down] < inner[down]) {
            low = outer[down];
            lowBase = inner[down];
          }
        }
        i += stop - start;
      }
      yield { channel: c, x, high, highBase, low, lowBase };
    }
  }
}
