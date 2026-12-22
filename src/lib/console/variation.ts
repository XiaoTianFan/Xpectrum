import { clamp } from './model';
import { randomSequence, starterNames, starterSequence, type Sequencer, type Step } from './midiDevices';

export function presetOf(s: Sequencer) {
  if (s.preset) return s.preset;
  // Older projects only recorded the grid.
  const raw = JSON.stringify(s.origin?.steps ?? s.steps);
  return (Object.keys(starterNames) as (keyof typeof starterNames)[]).find(
    (k) => JSON.stringify(starterSequence(k).steps) === raw,
  );
}

// Keep an immutable motif while trying out different seeds. The displayed
// cells are the performance, including for export. Only shuffle and chance
// need the RNG at note scheduling time.
export function varySequence(s: Sequencer, seed: number, amount = s.variation ?? 60, drums = false): Sequencer {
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
    const empty = starterSequence(drums ? 'kit' : 'arp').steps;
    for (const i of slots)
      if (i === slots[0] || rng() < 0.54) steps[i] = empty[i % 16].length ? empty[i % 16] : empty[0];
  }
  const kit = drums || s.preset === 'kit';
  const span = Math.max(4, 2 * s.division);
  for (let t = 0; t < slots.length; t++) {
    const i = slots[t];
    if (!steps[i].length || i % span === 0 || (kit && steps[i].some((n) => n.pitch === 38 || n.pitch === 36))) continue;
    if (rng() > a * 0.72) continue;
    const j = slots[Math.min(slots.length - 1, t + 1 + Math.floor(rng() * Math.max(1, s.division - 1)))];
    if (j % span !== 0 && (!kit || !steps[j].some((n) => n.pitch === 38 || n.pitch === 36)))
      [steps[i], steps[j]] = [steps[j], steps[i]];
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
