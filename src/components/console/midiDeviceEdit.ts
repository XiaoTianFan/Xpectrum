import { ride } from './liveControls';
import { canRecord } from '../../lib/console/automationRecorder';
import { omitLanes, midiRange, midiBaseValue } from '../../lib/console/midiLanes';
import { slicePattern, phraseDefault } from '../../lib/console/slicePhrase';
import { isKit } from '../../lib/console/instrument';
import { change, commit, session, setSession } from '../../lib/console/session';
import { type Track } from '../../lib/console/model';
import { asPart } from '../../lib/console/sparks';
import { compose, printLimitFor, printPerformanceTo } from '../../lib/console/midiEditing';
import {
  chordDefault,
  melodyDefault,
  midiDefault,
  starterSequence,
  type Melody,
  type MidiDevices,
} from '../../lib/console/midiDevices';
import { composeDegrees, type Progression } from '../../lib/console/progression';
import type { Scale } from '../../lib/console/tonality';
import { varySequence } from '../../lib/console/variation';
import { showPiano, adjust } from './desk';

export type Unit = 'sequence' | 'melody' | 'chords';
export const titles: Record<Unit, string> = {
  sequence: 'Step sequencer',
  melody: 'Sparks',
  chords: 'Chord generator',
};
export { scaleTitles, chordTitles } from '../../lib/console/midiLanes';
export const newSeed = () => crypto.getRandomValues(new Uint32Array(1))[0];

// A moving generator control must use the same catalog and musical
// boundaries as the MIDI compiler. Structural edits remain normal edits.
function recordMidi(track: Track, unit: Unit | 'progression', patch: object) {
  if (!canRecord(session(), track.id)) return false;
  const values: Record<string, number> = {};
  for (const [name, v] of Object.entries(patch)) {
    const key = 'midi.' + unit + '.' + name;
    const spec = midiRange(key, track.midiDevices);
    if (!spec) return false;
    values[key] = midiBaseValue(track.midiDevices?.melody, name, spec, v);
  }
  return ride(track.id, values);
}
export function updateDevices(track: Track, patch: Partial<MidiDevices>, name: string, gesture?: string) {
  const live = session().project.tracks.find((t) => t.id === track.id);
  if (!live?.instrument) return;
  if (patch.recorded != null && ride(track.id, { 'midi.recorded': +patch.recorded })) return;
  const updated = { ...(live.midiDevices ?? midiDefault), ...patch };
  let mix = live.mix;
  for (const unit of ['melody', 'sequence', 'chords'] as const)
    if (live.midiDevices?.[unit] && !updated[unit]) {
      mix = omitLanes(mix, 'midi.' + unit + '.');
      if (unit === 'chords') mix = omitLanes(mix, 'midi.progression.');
    }
  change(track.id, { midiDevices: updated, mix }, name, gesture ? 'device:' + track.id + ':' + gesture : undefined);
}
export function insertDevice(track: Track, unit: Unit) {
  const patch: Partial<MidiDevices> = {};
  if (unit === 'sequence') {
    const p = track.instrument.sampler;
    patch.sequence =
      p?.mode === 'slices'
        ? slicePattern(p, { ...phraseDefault, count: p.slices.length })
        : starterSequence(isKit(track.instrument) ? 'kit' : 'arp');
  }
  if (unit === 'chords')
    patch.chords = {
      ...chordDefault,
      ...(track.midiDevices?.melody && {
        shape: 'diatonic' as const,
        key: track.midiDevices.melody.root % 12,
        scale: track.midiDevices.melody.scale,
      }),
    };
  if (unit === 'melody') {
    const recorded = !!track.instrument.notes.length;
    const seq = track.midiDevices?.sequence;
    const m: Melody = { ...melodyDefault, seed: newSeed(), prompt: recorded ? 'recorded' : seq ? 'sequence' : 'fresh' };
    patch.melody = compose(
      isKit(track.instrument) || track.instrument.sampler?.mode === 'slices' ? asPart(m, 'percussion') : m,
      track,
      session().project,
    );
  }
  updateDevices(track, patch, 'Add ' + titles[unit]);
}
export function editDevice<K extends Unit>(
  track: Track,
  unit: K,
  patch: Partial<MidiDevices[K]>,
  gesture?: string,
  generate = false,
) {
  const live = session().project.tracks.find((t) => t.id === track.id);
  if (!live?.midiDevices?.[unit]) return;
  if (recordMidi(live, unit, patch)) return;
  const next = { ...live.midiDevices[unit], ...patch };
  if (unit === 'sequence' && ('seed' in patch || 'variation' in patch) && !('steps' in patch)) {
    const s = live.midiDevices.sequence;
    const updated = varySequence(
      s,
      'seed' in patch ? Number(patch.seed) : s.seed,
      'variation' in patch ? Number(patch.variation) : s.variation,
      isKit(live.instrument),
      live.instrument.sampler?.mode === 'slices' ? live.instrument.sampler : undefined,
    );
    updateDevices(live, { sequence: updated }, 'Vary step sequence', gesture ? unit + ':' + gesture : undefined);
    return;
  }
  const value = unit === 'melody' && generate ? compose(next as Melody, live, session().project) : next;
  updateDevices(
    live,
    { [unit]: value },
    (generate ? 'Generate ' : 'Edit ') + titles[unit],
    gesture ? unit + ':' + gesture : undefined,
  );
}

export function printLimit(t: Track) {
  return printLimitFor(t, session().project);
}
export function printPerformance(track: Track) {
  if (printLimit(track)) return;
  const { project, destination } = printPerformanceTo(track, session().project);
  commit('Print MIDI to new track', () => project);
  setSession({ track: destination.id, selected: [], region: undefined });
  showPiano(destination.id);
  adjust({ reveal: destination.id });
}
export function changeProgression(
  track: Track,
  patch: Partial<Progression>,
  key?: string,
  count?: number,
  scale?: Scale,
) {
  const c = session().project.tracks.find((t) => t.id === track.id)?.midiDevices?.chords;
  if (!c?.progression) return;
  if (recordMidi(track, 'progression', patch)) return;
  const p = { ...c.progression, ...patch };
  if (count != null) p.locks = p.locks.filter((i) => i < count);
  if (count != null || scale || ['seed', 'ending', 'style', 'tension'].some((field) => field in patch))
    p.degrees = composeDegrees(p, scale ?? c.scale, count);
  editDevice(track, 'chords', { progression: p, ...(scale && { scale }) }, key);
}
export function newProgression(track: Track) {
  const c = track.midiDevices.chords;
  const p = { ...c.progression };
  const old = p.degrees.join();
  // Some cadences or locks fully constrain the phrase. For short unlocked
  // progressions, avoid immediately offering the same chord sequence.
  for (let i = 0; i < 24; i++) {
    p.seed = newSeed();
    p.degrees = composeDegrees(p, c.scale);
    if (p.degrees.join() !== old) break;
  }
  if (!recordMidi(track, 'progression', { seed: p.seed })) editDevice(track, 'chords', { progression: p });
}
