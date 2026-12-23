import { makeSample } from './sampleData';
import { samplerPreset, sliceAt, type SampleSource, type SamplerPatch } from './sampler';
import { randomSequence } from './tonality';

// Original short recordings synthesized locally. They become regular
// editable sample buffers, including when copied, printed or saved.
export const sampleNames = {
  glass: 'Glass mallet',
  string: 'Nylon pluck',
  reed: 'Reed organ',
  tines: 'Layered tines',
  kit: 'Pocket drums',
  break: 'Pocket break',
};
export type FactorySample = keyof typeof sampleNames;
const cache = new Map<FactorySample, SampleSource>();
const rate = 32000;
const c4 = 261.6255653;
// A factory multisample made from five pitched strikes, each recorded
// twice with a different hammer and pickup response.
const pitches = [40, 47, 54, 61, 68].flatMap((root) => [root, root]);
function tines() {
  const length = Math.floor(rate * 1.45);
  const x = new Float32Array(pitches.length * length);
  for (let i = 0; i < pitches.length; i++) {
    const hz = 440 * 2 ** ((pitches[i] - 69) / 12);
    const hard = !!(i % 2);
    for (let j = 0; j < length; j++) {
      const t = j / rate,
        a = 2 * Math.PI * hz * t;
      const env = Math.min(1, j / (hard ? 22 : 64)) * Math.min(1, (length - j) / (rate * 0.115));
      const bend = (hard ? 0.21 : 0.065) * Math.exp(-6 * t) * Math.sin(2 * a);
      const body = 0.53 * Math.exp(-(1.65 + hz * 0.001) * t) * Math.sin(a + bend);
      const bell = (hard ? 0.2 : 0.052) * Math.exp(-6 * t) * Math.sin(a * 4.004);
      const hammer = (hard ? 0.12 : 0.032) * Math.exp(-17 * t) * Math.sin(a * (hard ? 7.23 : 6.64));
      x[i * length + j] = env * (body + bell + hammer);
    }
  }
  return makeSample(sampleNames.tines, rate, [x]);
}
function instrument(which: FactorySample) {
  if (which === 'tines') return tines();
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
export const hasFactorySample = (which: FactorySample) => cache.has(which);
export function factorySample(
  which: FactorySample,
  prepared?: SampleSource,
): { sample: SampleSource; sampler: SamplerPatch } {
  let sample = cache.get(which);
  if (!sample) {
    sample = prepared ?? instrument(which);
    cache.set(which, sample);
  }
  const sampler = samplerPreset(which === 'kit' ? 'kit' : which === 'break' ? 'chops' : 'clean', sample);
  if (which === 'tines') {
    sampler.mode = 'zones';
    sampler.preset = 'mapped';
    sampler.release = 285;
    sampler.slices = pitches.map((root, i) => ({ ...sliceAt((i * sample.frames) / pitches.length), root }));
  } else if (which === 'kit' || which === 'break') {
    const count = which === 'kit' ? 8 : 16;
    sampler.slices = Array.from({ length: count }, (_, i) => ({
      ...sliceAt(Math.floor((i * sample.frames) / count)),
      group: which === 'kit' && (i === 2 || i === 3) ? 1 : 0,
    }));
  } else if (which === 'reed') sampler.loop = 'forward';
  else sampler.release = which === 'glass' ? 570 : 220;
  return { sample, sampler };
}
