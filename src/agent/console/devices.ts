import { check } from '../jobs';
import type { Op } from './schema';
import { type Context, instrument, setTrack, only } from './context';
import { type Track, clamp } from '../../lib/console/model';
import { isKit } from '../../lib/console/instrument';
import {
  chordDefault,
  melodyDefault,
  midiDefault,
  starterNames,
  type MidiDevices,
} from '../../lib/console/midiDevices';
import { midiDevicesSchema } from '../../lib/console/midiDevicesSchema';
import { midiSetting, omitLanes } from '../../lib/console/midiLanes';
import { composeDegrees, progressionDefault } from '../../lib/console/progression';
import { patternFor, varySequence, nextSequenceSeed } from '../../lib/console/variation';
import { compose, guideFor } from '../../lib/console/midiEditing';
import { asPart } from '../../lib/console/sparks';
import { slicePattern, phraseDefault, originalPhrase } from '../../lib/console/slicePhrase';
import { notes } from './notes';

const randomSeed = () => crypto.getRandomValues(new Uint32Array(1))[0];
function checked(d: MidiDevices) {
  const result = midiDevicesSchema.safeParse(d);
  if (!result.success) {
    const e = result.error.issues[0];
    check(false, 'Invalid ' + e.path.join('.') + ' · ' + e.message);
  }
  return d;
}
type Device = Op<'device'>;
export function phrase(c: Context, a: Op<'phrase'>) {
  const t = instrument(c, a.track);
  const { sampler: p, sample } = t.instrument;
  check(p && sample && p.mode !== 'keys' && p.slices.length, 'Select a mapped sampler with slices or key zones.');
  const { op, track, target, ...patch } = a;
  if (target === 'original') {
    only(patch, 'start');
    const incoming = originalPhrase(p, sample, a.start);
    const result = notes(c, { op: 'notes', track, mode: 'append', notes: incoming });
    const updated = instrument(c, t.id);
    if (updated.midiDevices && !updated.midiDevices.recorded)
      setTrack(c, updated, { midiDevices: { ...updated.midiDevices, recorded: true } });
    return {
      ...result,
      cueAt: a.start,
      summary: t.name + ' · Append original slice timing · ' + incoming.length + ' notes',
    };
  }
  const count = a.count ?? p.slices.length;
  check(
    a.fill === undefined || (a.order === 'pulse' && a.fill <= count),
    'Use fill with pulse, up to the number of steps.',
  );
  const setup = { ...phraseDefault, ...patch, count, fill: a.fill ?? Math.min(count, phraseDefault.fill) };
  const sequence = slicePattern(p, setup);
  setTrack(c, t, { midiDevices: checked({ ...(t.midiDevices ?? midiDefault), sequence }) });
  return {
    track: t.id,
    cueAt: a.start,
    count,
    seed: setup.seed,
    summary:
      t.name +
      ' · ' +
      (t.midiDevices?.sequence ? 'Replace' : 'Create') +
      ' step pattern · ' +
      setup.order +
      ' · ' +
      count +
      ' steps',
  };
}
function sequencer(t: Track, a: Device) {
  const old = t.midiDevices?.sequence;
  const p = t.instrument.sampler;
  const pads = p?.mode === 'slices' ? p : undefined;
  const drums = isKit(t.instrument);
  check(!a.preset || Object.hasOwn(starterNames, a.preset), 'Unknown sequencer preset.');
  const q = a.sequence ?? {};
  const steps = q.steps;
  check(!steps || (!a.preset && !a.newSeed), 'Use a preset, variation, or custom steps at a time.');
  check(!(a.newSeed && q.seed !== undefined), 'Use newSeed or an exact seed.');
  const pattern = a.preset ? patternFor(a.preset as keyof typeof starterNames, pads) : undefined;
  const init =
    old ??
    pattern ??
    (pads ? slicePattern(pads, { ...phraseDefault, count: p.slices.length }) : patternFor(drums ? 'kit' : 'arp'));
  const start = pattern
    ? {
        ...init,
        steps: pattern.steps,
        count: pattern.count,
        preset: pattern.preset,
        seed: pattern.seed,
        origin: undefined,
        muted: undefined,
      }
    : init;
  const next = { ...start, ...q, enabled: a.enabled ?? q.enabled ?? start.enabled };
  if (steps) {
    check(steps.length || q.count, 'Supply a step count.');
    return { ...next, count: q.count ?? steps.length, preset: undefined, origin: undefined };
  }
  if (a.newSeed || q.seed !== undefined || q.variation !== undefined) {
    const base = { ...next, seed: start.seed };
    const seed = a.newSeed ? nextSequenceSeed(base, randomSeed(), drums, pads) : next.seed;
    return varySequence(base, seed, base.variation, drums, pads);
  }
  return next;
}
function sparks(c: Context, t: Track, a: Device) {
  const q = a.sparks ?? {};
  const old = t.midiDevices?.melody;
  const part =
    q.part ?? old?.part ?? (isKit(t.instrument) || t.instrument.sampler?.mode === 'slices' ? 'percussion' : 'melody');
  let start = old ?? { ...melodyDefault, seed: randomSeed() };
  if (part !== (start.part ?? 'melody')) start = asPart(start, part);
  if (a.guide === null) start = { ...start, guide: undefined };
  else if (a.guide) {
    const src = instrument(c, a.guide);
    check(
      src.midiDevices?.chords?.mode === 'progression' && src.midiDevices.chords.progression,
      'Choose a track with a progression.',
    );
    start = { ...start, ...guideFor(src, start) };
  }
  check(!(a.newSeed && q.seed !== undefined), 'Use newSeed or an exact seed.');
  const enabled = a.enabled ?? q.enabled ?? start.enabled;
  const m = { ...start, ...q, part, enabled, seed: a.newSeed ? randomSeed() : (q.seed ?? start.seed) };
  if (a.steps) m.tokens = Array(a.steps).fill(0);
  check(m.division <= 4 || part === 'percussion', 'Sparks melody and bass use divisions up to four.');
  if (
    old &&
    !a.steps &&
    !a.newSeed &&
    a.guide === undefined &&
    Object.keys(q).every((key) =>
      ['repeats', 'enabled', 'swing', 'gate', 'transpose', 'velocity', 'feel', 'start'].includes(key),
    )
  )
    return m;
  return compose(m, t, c.project);
}
function harmony(c: Context, t: Track, a: Device) {
  const old = t.midiDevices?.chords;
  const ch = { ...(old ?? chordDefault), ...a.chords };
  ch.enabled = a.enabled ?? ch.enabled;
  if (a.device === 'chords') return { ...ch, mode: 'manual' as const };
  const patch = a.progression ?? {};
  const previous = ch.progression;
  const p = {
    ...(previous ?? { ...progressionDefault, beats: clamp(c.project.beats, 1, 8), seed: randomSeed() }),
    ...patch,
  };
  check(!(a.newSeed && patch.seed !== undefined), 'Use newSeed or an exact seed.');
  check(!patch.degrees || (!a.newSeed && !a.count), 'Supply degrees, or generate using count and seed.');
  if (!patch.degrees) {
    if (a.count) p.locks = p.locks.filter((i) => i < a.count);
    if (
      a.newSeed ||
      !previous ||
      a.count ||
      a.chords?.scale ||
      ['style', 'ending', 'tension', 'seed'].some((k) => k in patch)
    ) {
      for (let i = 0; i < (a.newSeed ? 24 : 1); i++) {
        if (a.newSeed) p.seed = randomSeed();
        p.degrees = composeDegrees(p, ch.scale, a.count);
        if (p.degrees.join() !== previous?.degrees.join()) break;
      }
    }
  }
  return { ...ch, mode: 'progression' as const, progression: p };
}
function revised(c: Context, t: Track, a: Device): MidiDevices {
  const d = t.midiDevices ?? midiDefault;
  const { op, track, device, enabled, remove, ...values } = a;
  if (device === 'sequence') {
    only(values, 'preset', 'sequence', 'newSeed');
    return { ...d, sequence: sequencer(t, a) };
  }
  if (device === 'sparks') {
    only(values, 'sparks', 'steps', 'guide', 'newSeed');
    return { ...d, melody: sparks(c, t, a) };
  }
  if (device === 'recorded') {
    only(values);
    check(enabled !== undefined, 'Set enabled for recorded MIDI.');
    return { ...d, recorded: enabled };
  }
  only(values, 'chords', ...(device === 'progression' ? ['progression', 'count', 'newSeed'] : []));
  return { ...d, chords: harmony(c, t, a) };
}
export function device(c: Context, a: Device) {
  const t = instrument(c, a.track);
  const kind = a.device;
  if (a.remove) {
    only(a, 'op', 'track', 'device', 'remove');
    check(kind !== 'recorded', 'Disable recorded notes with enabled instead.');
    const unit = kind === 'sparks' ? 'melody' : kind === 'progression' ? 'chords' : kind;
    const d = t.midiDevices;
    check(d?.[unit], 'Device is absent.');
    let mix = omitLanes(t.mix, 'midi.' + unit + '.');
    if (unit === 'chords') mix = omitLanes(mix, 'midi.progression.');
    setTrack(c, t, { midiDevices: { ...d, [unit]: undefined }, mix });
  } else setTrack(c, t, { midiDevices: checked(revised(c, t, a)) });
  return { track: t.id, summary: t.name + ' · ' + (a.remove ? 'Remove ' : 'Edit ') + kind };
}
// Apply all changes to a generator before recomposing once.
export function deviceValues(c: Context, t: Track, values: Map<string, number>) {
  const patch = new Map<Device['device'], Record<string, unknown>>();
  for (const [key, value] of values) {
    const [, unit, name] = key.split('.');
    check(Number.isInteger(value), key + ' requires an integer.');
    const device = (unit === 'melody' ? 'sparks' : unit) as Device['device'];
    const group = patch.get(device) ?? {};
    group[name ?? 'enabled'] = midiSetting(key, value);
    patch.set(device, group);
  }
  let d = t.midiDevices ?? midiDefault;
  for (const [device, group] of patch) {
    const a: Device = { op: 'device', track: t.id, device };
    if (device === 'recorded') a.enabled = !!group.enabled;
    else if (device === 'chords') {
      a.chords = group;
      if (d.chords?.mode === 'progression') a.device = 'progression';
    } else a[device] = group;
    d = revised(c, { ...t, midiDevices: d }, a);
  }
  return checked(d);
}
