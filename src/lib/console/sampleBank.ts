import { makeSample } from './sampleData';
import { samplerPreset, sliceAt, type SampleSource, type SamplerPatch } from './sampler';
import { randomSequence } from './tonality';

// Original short recordings synthesized locally. They become regular
// editable sample buffers, including when copied, printed or saved.
export const sampleNames = {
  glass: 'Glass mallet',
  string: 'Nylon pluck',
  reed: 'Reed organ',
  kit: 'Pocket drums',
  break: 'Pocket break',
};
export type FactorySample = keyof typeof sampleNames;
const cache = new Map<FactorySample, SampleSource>();
const rate = 32000;
const c4 = 261.6255653;
function instrument(which: FactorySample) {
  const rng = randomSequence(4271);
  const notes = which === 'kit' || which === 'break';
  const frames = notes ? rate * 2 : rate * 1.6;
  const x = new Float32Array(frames);
  const tau = 2 * Math.PI;
  if (notes) {
    function hit(voice: number, at: number, velocity: number) {
      let low = 0;
      for (let i = 0; i < Math.min(frames - at, rate * (which === 'kit' ? 0.25 : 0.42)); i++) {
        const t = i / rate;
        const noise = rng() * 2 - 1;
        low += 0.42 * (noise - low);
        const high = noise - low;
        let y = 0;
        if (voice === 0)
          y =
            0.85 * Math.sin(tau * (51 * t + 2.2 * (1 - Math.exp(-93 * t)))) * Math.exp(-16 * t) +
            high * 0.28 * Math.exp(-650 * t);
        else if (voice === 1) y = 0.52 * Math.sin(tau * 187 * t) * Math.exp(-36 * t) + 0.78 * noise * Math.exp(-23 * t);
        else if (voice > 5)
          y =
            0.68 *
              Math.sin(tau * ((voice === 6 ? 108 : 167) * t + 0.64 * (1 - Math.exp(-56 * t)))) *
              Math.exp(-15 * t) +
            0.42 * noise * Math.exp(-137 * t);
        else {
          const metal = Math.sin(tau * 4277 * t) + Math.cos(tau * 6088 * t) + Math.sin(tau * 7945 * t);
          y = (0.48 * high + (voice === 4 ? 0.135 : 0.041) * metal) * Math.exp(-[0, 0, 65, 14, 11, 9][voice] * t);
        }
        x[at + i] += y * velocity * Math.min(1, i / 5, which === 'kit' ? (rate * 0.25 - i) / 150 : 1);
      }
    }
    if (which === 'kit') for (let i = 0; i < 8; i++) hit(i, rate * 0.25 * i, 1);
    else {
      for (const i of [0, 3, 7, 10, 11]) hit(0, (i * rate) / 8, i % 2 ? 0.65 : 1);
      for (const i of [4, 12, 15]) hit(1, (i * rate) / 8, i === 15 ? 0.45 : 1);
      for (let i = 0; i < 16; i += 2) hit(i === 14 ? 3 : 2, (i * rate) / 8, i % 4 ? 0.44 : 0.73);
    }
  } else
    for (let i = 0; i < frames; i++) {
      const t = i / rate,
        a = tau * c4 * t,
        attack = Math.min(1, i / (which === 'reed' ? 980 : 28));
      const fade = Math.min(1, (frames - i) / 1300);
      if (which === 'string')
        x[i] =
          attack *
          fade *
          (0.48 * Math.sin(a) * Math.exp(-2.4 * t) +
            0.31 * Math.sin(a * 2.002) * Math.exp(-3.8 * t) +
            0.15 * Math.sin(a * 3.006) * Math.exp(-7 * t) +
            0.26 * (rng() * 2 - 1) * Math.exp(-140 * t));
      else if (which === 'reed')
        x[i] =
          attack *
          fade *
          (0.4 * Math.sin(a) +
            0.25 * Math.sin(2 * a) +
            0.12 * Math.sin(a * 3) +
            0.07 * Math.sin(4 * a) +
            0.06 * Math.sin(7 * a));
      else
        x[i] =
          attack *
          fade *
          (0.51 * Math.sin(a) * Math.exp(-3 * t) +
            0.24 * Math.sin(a * 3.91) * Math.exp(-5 * t) +
            0.19 * Math.sin(a * 6.19) * Math.exp(-9 * t) +
            0.09 * Math.sin(a * 9.1) * Math.exp(-16 * t));
    }
  return makeSample(sampleNames[which], rate, [x]);
}
export function factorySample(which: FactorySample): { sample: SampleSource; sampler: SamplerPatch } {
  let sample = cache.get(which);
  if (!sample) {
    sample = instrument(which);
    cache.set(which, sample);
  }
  const sampler = samplerPreset(which === 'kit' ? 'kit' : which === 'break' ? 'chops' : 'clean', sample);
  if (which === 'kit' || which === 'break') {
    const count = which === 'kit' ? 8 : 16;
    sampler.slices = Array.from({ length: count }, (_, i) => ({
      ...sliceAt(Math.floor((i * sample.frames) / count)),
      group: which === 'kit' && (i === 2 || i === 3) ? 1 : 0,
    }));
  } else if (which === 'reed') sampler.loop = 'forward';
  else sampler.release = which === 'glass' ? 570 : 220;
  return { sample, sampler };
}
