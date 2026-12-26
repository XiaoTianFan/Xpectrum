import { padPitch, type SamplerPatch } from './sampler';
import { drumPitches } from './sparksTypes';
import { clamp } from './model';
import { randomSequence, starterNames, starterSequence, type Sequencer, type Step } from './midiDevices';

let legacy: Array<{ name: keyof typeof starterNames; steps: Step[][] }>;
const legacyPresets = () =>
  (legacy ??= (Object.keys(starterNames) as (keyof typeof starterNames)[]).map((name) => ({
    name,
    steps: starterSequence(name).steps,
  })));
export function presetOf(s: Sequencer) {
  if (s.preset) return s.preset;
  // Older projects only recorded the grid. Compare fields independent of
  // key order, usually leaving after the first mismatch without serializing.
  const grid = s.origin?.steps ?? s.steps;
  return legacyPresets().find(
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

function sameCells(a: Step[][], b: Step[][], i: number) {
  const left = a[i],
    right = b[i];
  return (left?.length ?? 0) === (right?.length ?? 0) && !left?.some((n) => !right?.some((r) => r.pitch === n.pitch));
}

// Vary individual kit strokes, even if they coincide with an anchor.
// A hat on a backbeat can move without dragging the snare with it.
// Prefer nearby rests, keeping the density, pad assignments and hand count.
function varyDrums(
  s: Sequencer,
  steps: Step[][],
  slots: number[],
  amount: number,
  rng: () => number,
  pads?: SamplerPatch,
) {
  const kick = pads ? padPitch(pads, 0) : 36;
  const snare = pads ? padPitch(pads, 1 % pads.slices.length) : 38;
  const width = Math.max(1, Math.floor(s.division / 2));
  const rests = new Set(slots.filter((i) => !steps[i].length));
  const candidates = slots.flatMap((i) =>
    steps[i]
      .filter((n) => i !== 0 && (i % s.division !== 0 || (n.pitch !== kick && n.pitch !== snare)))
      .map((n) => ({ i, n, rank: rng() + (i % s.division === 0 ? 0.21 : 0) })),
  );
  candidates.sort((a, b) => a.rank - b.rank);
  let remaining = Math.max(amount >= 0.25 ? 1 : 0, Math.round(amount * candidates.length * 0.58));
  const requested = remaining;
  for (const { i, n } of candidates) {
    if (!remaining || !rests.size) break;
    const direction = rng() < 0.5 ? 1 : -1;
    for (let d = 1; d <= width; d++) {
      const j = rests.has(i + d * direction) ? i + d * direction : i - d * direction;
      if (!rests.delete(j)) continue;
      steps[j] = [n];
      steps[i] = steps[i].filter((hit) => hit !== n);
      remaining--;
      break;
    }
  }
  if (amount < 0.25 || remaining < requested) return;

  // A grid made exclusively of anchors has no movable hits. Answer a
  // strong hit with a softer pickup instead of displacing the main beat.
  const attacks = slots.filter((i) => steps[i].length);
  if (rests.size && attacks.length) {
    const beat = Math.floor(rng() * attacks.length);
    const source = attacks[beat];
    const hit = steps[source][Math.floor(rng() * steps[source].length)];
    const pickup = [...rests].sort((a, b) => Math.abs(a - source) - Math.abs(b - source)).slice(0, 3);
    const i = pickup[Math.floor(rng() * pickup.length)];
    steps[i] = [{ ...hit, length: 1, velocity: Math.max(1, Math.round(hit.velocity * 0.58)) }];
  } else if (candidates.length) {
    // No rests. Swap two single-pad hits if possible. For a continuous
    // run of hats, leave a few holes without removing any part entirely.
    const singles = candidates.filter(({ i }) => steps[i].length === 1);
    if (singles.length) {
      const first = singles[0];
      const other = singles.find(({ n }) => n.pitch !== first.n.pitch);
      if (other) {
        [steps[first.i], steps[other.i]] = [steps[other.i], steps[first.i]];
        return;
      }
    }
    const counts = new Uint16Array(128);
    for (const i of slots) for (const hit of steps[i]) counts[hit.pitch]++;
    let holes = Math.max(1, Math.round((amount * slots.length) / 4));
    for (const { i, n } of candidates) {
      if (counts[n.pitch] < 2) continue;
      counts[n.pitch]--;
      steps[i] = steps[i].filter((hit) => hit !== n);
      if (!--holes) break;
    }
  }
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
  const steps = Array.from({ length: Math.max(s.count, reference.length) }, (_, i) =>
    muted.has(i) ? (s.steps[i] ?? []) : (reference[i] ?? []),
  );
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
  if (kit) varyDrums(s, steps, slots, a, rng, pads);
  else {
    const span = Math.max(4, 2 * s.division);
    for (let t = 0; t < slots.length; t++) {
      const i = slots[t];
      if (!steps[i].length || i % span === 0 || rng() > a * 0.72) continue;
      const j = slots[Math.min(slots.length - 1, t + 1 + Math.floor(rng() * Math.max(1, s.division - 1)))];
      if (j % span !== 0) [steps[i], steps[j]] = [steps[j], steps[i]];
    }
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
  // A very short phrase or an unlucky shuffle can change only velocity.
  // If there is space, let one offbeat move at normal variation depths.
  if (!kit && a >= 0.25 && slots.every((i) => sameCells(reference, steps, i))) {
    const moves = play.filter((i) => i !== slots[0] && !steps[i + 1]?.length && slots.includes(i + 1));
    if (moves.length) {
      const i = moves[Math.floor(rng() * moves.length)];
      [steps[i], steps[i + 1]] = [steps[i + 1], steps[i]];
    }
  }
  return { ...out, steps };
}

// New seed looks for a visibly distinct grid. Manual entry always plays
// the exact seed. A one-slot or fully constrained pattern may only have
// accent variations, so cap the search and use the first seed in that case.
export function nextSequenceSeed(s: Sequencer, candidate: number, drums = false, pads?: SamplerPatch) {
  const advance = (n: number) => (n + 0x9e3779b9) >>> 0;
  const original = s.origin?.seed ?? s.seed;
  while (candidate === s.seed || candidate === original) candidate = advance(candidate);
  if (s.variation === 0) return candidate;
  const active = Array.from({ length: s.count }, (_, i) => i).filter((i) => !s.muted?.includes(i));
  if (!active.length) return candidate;
  for (let i = 0, seed = candidate; i < 12; i++, seed = advance(seed)) {
    if (seed === s.seed || seed === original) continue;
    const result = varySequence(s, seed, s.variation, drums, pads);
    if (active.some((i) => !sameCells(s.steps, result.steps, i))) return seed;
  }
  return candidate;
}
