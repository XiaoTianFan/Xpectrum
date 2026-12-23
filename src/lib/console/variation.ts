import { padPitch, type SamplerPatch } from './sampler';
import { drumPitches } from './sparksTypes';
import { clamp } from './model';
import { randomSequence, starterNames, starterSequence, type Sequencer, type Step } from './midiDevices';

const legacy = (Object.keys(starterNames) as (keyof typeof starterNames)[]).map((name) => ({
  name,
  steps: starterSequence(name).steps,
}));
export function presetOf(s: Sequencer) {
  if (s.preset) return s.preset;
  // Older projects only recorded the grid. Compare fields independent of
  // key order, usually leaving after the first mismatch without serializing.
  const grid = s.origin?.steps ?? s.steps;
  return legacy.find(
    ({ steps }) =>
      steps.length === grid.length &&
      grid.every(
        (group, i) =>
          group.length === steps[i].length &&
          group.every((hit, j) => {
            const n = steps[i][j];
            return (
              n.pitch === hit.pitch && n.velocity === hit.velocity && n.length === hit.length && n.chance === hit.chance
            );
          }),
      ),
  )?.name;
}

// Fold pitches in musical order onto the available slices. On a very
// short map collisions become one hit, retaining the strongest accent.
export function fitSteps(steps: Step[][], pads: SamplerPatch, drums = false) {
  const pitches = [...new Set(steps.flat().map((s) => s.pitch))].sort((a, b) => a - b);
  const count = pads.slices.length;
  const map = new Map(
    pitches.map((n, i) => {
      const part = drums ? drumPitches.indexOf(n) : -1;
      return [n, padPitch(pads, (part < 0 ? i : part) % count)];
    }),
  );
  return steps.map((hits) => {
    const group: Step[] = [];
    for (const n of hits) {
      const pitch = map.get(n.pitch);
      const j = group.findIndex((s) => s.pitch === pitch);
      if (j < 0) group.push({ ...n, pitch });
      else if (group[j].velocity < n.velocity) group[j] = { ...n, pitch };
    }
    return group;
  });
}
export function patternFor(name: keyof typeof starterNames, p?: SamplerPatch) {
  const next = starterSequence(name);
  if (p?.mode === 'slices') next.steps = fitSteps(next.steps, p, name === 'kit');
  return next;
}

// Keep an immutable motif while trying out different seeds. The displayed
// cells are the performance, including for export. Only shuffle and chance
// need the RNG at note scheduling time.
export function varySequence(
  s: Sequencer,
  seed: number,
  amount = s.variation ?? 60,
  drums = false,
  pads?: SamplerPatch,
): Sequencer {
  const origin = s.origin ?? { steps: s.steps, seed: s.seed };
  const out = { ...s, seed, variation: amount, origin };
  if (!amount || seed === origin.seed) return { ...out, steps: origin.steps };
  const rng = randomSequence(seed);
  const muted = new Set(s.muted);
  const a = amount / 100;
  const reference = origin.steps;
  const steps = Array.from({ length: Math.max(s.count, reference.length) }, (_, i) => reference[i] ?? []);
  // Treat a chord as one onset. Re-order whole hits in short neighborhoods,
  // favoring offbeats. A kit preserves its kick/snare anchors and pad pitches.
  const slots = steps
    .slice(0, s.count)
    .map((_, i) => i)
    .filter((i) => !muted.has(i));
  if (!slots.length) return { ...out, steps };
  const groups = slots.filter((i) => steps[i].length);
  if (!groups.length) {
    const empty = patternFor(drums || pads ? 'kit' : 'arp', pads).steps;
    for (const i of slots)
      if (i === slots[0] || rng() < 0.54) steps[i] = empty[i % 16].length ? empty[i % 16] : empty[0];
  }
  const kit = !!pads || drums || s.preset === 'kit';
  const bass = pads ? padPitch(pads, 0) : 36,
    snare = pads ? padPitch(pads, 1 % pads.slices.length) : 38;
  const anchor = (n: Step) => n.pitch === bass || n.pitch === snare;
  const span = Math.max(4, 2 * s.division);
  for (let t = 0; t < slots.length; t++) {
    const i = slots[t];
    if (!steps[i].length || i % span === 0 || (kit && steps[i].some(anchor))) continue;
    if (rng() > a * 0.72) continue;
    const j = slots[Math.min(slots.length - 1, t + 1 + Math.floor(rng() * Math.max(1, s.division - 1)))];
    if (j % span !== 0 && (!kit || !steps[j].some(anchor))) [steps[i], steps[j]] = [steps[j], steps[i]];
  }
  const pool = Array.from(new Set(groups.flatMap((i) => (reference[i] ?? []).map((n) => n.pitch))));
  const play = slots.filter((i) => steps[i].length);
  const accent = play[Math.floor(rng() * play.length)];
  for (const i of play) {
    const hits = steps[i];
    const length = () => Math.floor(rng() * 3) - 1;
    steps[i] = hits.map((n, j): Step => {
      let pitch = n.pitch;
      if (!kit && hits.length === 1 && i !== slots[0] && rng() < a * 0.6) {
        if (pool.length > 1) pitch = pool[Math.floor(rng() * pool.length)];
        else if (n.pitch <= 115) pitch += 12;
        else pitch -= 12;
      }
      const drift = Math.round((rng() - 0.5) * 46 * a);
      let velocity = clamp(n.velocity + drift, 1, 127);
      if (i === accent && !j && velocity === n.velocity) velocity = n.velocity > 79 ? n.velocity - 6 : n.velocity + 6;
      const duration = !kit && n.length > 1 && rng() < a * 0.55 ? clamp(n.length + length(), 1, 16) : n.length;
      return { ...n, pitch, velocity, length: duration };
    });
  }
  return { ...out, steps };
}
