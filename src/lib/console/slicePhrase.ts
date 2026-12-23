import { sequenceDefault, type Sequencer, type Step } from './midiDevices';
import { keyGroups, padPitch, sliceEnd, type SamplerPatch, type SampleSource } from './sampler';
import { clamp } from './model';
import { randomSequence } from './tonality';
import type { MidiNote } from './instrument';

export const phraseOrders = {
  straight: 'In order',
  reverse: 'Reverse',
  bounce: 'Back and forth',
  shuffle: 'Shuffle',
  scatter: 'Scatter',
  pulse: 'Euclidean',
};
export type SlicePhrase = {
  order: keyof typeof phraseOrders;
  start: number;
  count: number;
  division: number;
  repeats: number;
  fill: number;
  swing: number;
  seed: number;
};
export const phraseDefault: SlicePhrase = {
  order: 'straight',
  start: 0,
  count: 16,
  division: 4,
  repeats: 2,
  fill: 9,
  swing: 0,
  seed: 2759,
};
// A velocity-split map must place each cut inside its own velocity
// bracket. Use the pattern's accent within the bracket.
function velocityFor(p: SamplerPatch) {
  const scale = new Float64Array(p.slices.length);
  const floor = new Float64Array(p.slices.length);
  if (p.mode === 'zones' && p.layers !== 'cycle')
    for (const group of keyGroups(p)) {
      group.cuts.forEach((cut, i) => {
        const n = group.cuts.length;
        floor[cut] = Math.ceil((i * 127) / n);
        scale[cut] = (Math.ceil(((i + 1) * 127) / n) - floor[cut]) / 127;
      });
    }
  return (n: number, v: number) => (scale[n] ? floor[n] + Math.ceil(v * scale[n]) : v);
}
export function slicePattern(p: SamplerPatch, settings: SlicePhrase): Sequencer {
  const { count, division, repeats, order, fill, seed, start, swing } = settings;
  const slots = p.slices.length,
    rng = randomSequence(seed);
  const ids = p.slices.map((_, i) => i);
  const steps: Step[][] = [];
  const chooseVelocity = velocityFor(p);
  let last = -1;
  for (let i = 0; i < count; i++) {
    const index = i % slots;
    if (!index && order === 'shuffle')
      for (let j = slots - 1; j > 0; j--) {
        const k = Math.floor(rng() * (j + 1));
        [ids[j], ids[k]] = [ids[k], ids[j]];
      }
    let n = index;
    if (order === 'reverse') n = slots - 1 - index;
    else if (order === 'shuffle') n = ids[index];
    else if (order === 'bounce' && slots > 1) n = slots - 1 - Math.abs((i % (2 * (slots - 1))) - (slots - 1));
    else if (order === 'pulse' || order === 'scatter') {
      if (order === 'pulse' && (i * fill) % count >= fill) {
        steps.push([]);
        continue;
      }
      n = Math.floor(rng() * slots);
      if (n === last) n = (n + 1) % slots;
      last = n;
    }
    const velocity =
      order === 'pulse' || order === 'scatter' ? clamp(Math.round((i % 4 ? 81 : 100) + rng() * 18), 1, 127) : 108;
    steps.push([{ pitch: padPitch(p, n), velocity: chooseVelocity(n, velocity), chance: 100, length: 1 }]);
  }
  return { ...sequenceDefault, count, division, repeats, steps, gate: 100, seed, start, swing };
}
// Preserve a performance's own uneven timing and the silence between
// attacks without imposing the step editor's quantization.
export function originalPhrase(p: SamplerPatch, s: SampleSource, at = 0): MidiNote[] {
  const chooseVelocity = velocityFor(p);
  return p.slices.map((zone, i) => ({
    id: crypto.randomUUID(),
    pitch: padPitch(p, i),
    velocity: chooseVelocity(i, 127),
    start: at + (zone.frame - p.start) / s.rate,
    duration: (sliceEnd(p, i) - zone.frame) / s.rate,
  }));
}
