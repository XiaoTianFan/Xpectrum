import { slicePattern, phraseDefault } from '../../lib/console/slicePhrase';
import { isKit } from '../../lib/console/instrument';
import { change, commit, session, setSession } from '../../lib/console/session';
import { addTrack, changeTrack, newTrack, type Track } from '../../lib/console/model';
import { asPart, generateSparks } from '../../lib/console/sparks';
import { expressionLimit, noteLimit, noteSummary } from '../../lib/console/instrument';
import {
  chordDefault,
  melodyDefault,
  midiDefault,
  performedNotes,
  sequenceNotes,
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
export const scaleTitles = {
  major: 'Major',
  minor: 'Natural minor',
  harmonic: 'Harmonic minor',
  dorian: 'Dorian',
  mixolydian: 'Mixolydian',
  lydian: 'Lydian',
  phrygian: 'Phrygian',
};
export const chordTitles = {
  diatonic: 'In key · Triads',
  diatonic7: 'In key · Sevenths',
  major: 'Major',
  minor: 'Minor',
  major7: 'Major 7',
  minor7: 'Minor 7',
  dominant: 'Dominant 7',
  sus2: 'Suspended 2',
  sus4: 'Suspended 4',
  diminished: 'Diminished',
  augmented: 'Augmented',
  add9: 'Add 9',
  fifth: 'Fifth',
  octaves: 'Octaves',
};

export const newSeed = () => crypto.getRandomValues(new Uint32Array(1))[0];

function compose(m: Melody, track: Track) {
  const { bpm, beats } = session().project;
  const seq = track.midiDevices?.sequence;
  const prompt =
    m.prompt === 'sequence' && seq
      ? sequenceNotes({ ...seq, repeats: 1 }, bpm)
      : m.prompt === 'recorded'
        ? track.instrument.notes
        : [];
  return generateSparks(m, bpm, beats, prompt);
}

export function updateDevices(track: Track, patch: Partial<MidiDevices>, name: string, gesture?: string) {
  const live = session().project.tracks.find((t) => t.id === track.id);
  if (!live?.instrument) return;
  const updated = { ...(live.midiDevices ?? midiDefault), ...patch };
  change(track.id, { midiDevices: updated }, name, gesture ? 'device:' + track.id + ':' + gesture : undefined);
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
  const value = unit === 'melody' && generate ? compose(next as Melody, live) : next;
  updateDevices(
    live,
    { [unit]: value },
    (generate ? 'Generate ' : 'Edit ') + titles[unit],
    gesture ? unit + ':' + gesture : undefined,
  );
}

export function printLimit(track: Track) {
  const { project } = session();
  const notes = performedNotes(track, project);
  if (!notes.length) return 'No MIDI output';
  if (project.tracks.length >= 512) return 'No free tracks';
  if (notes.length > noteLimit || noteSummary(notes).expressions > expressionLimit)
    return 'Reduce pattern length or repeats';
  return '';
}

// A new playable track retains the sound, routing, and automation, while
// the original inputs are still available to edit. The operation, including
// handing any mute/solo automation to the new part, is one undo step.
export function printPerformance(track: Track) {
  const { project } = session();
  if (printLimit(track)) return;
  const notes = performedNotes(track, project).map((n) => ({ ...n, id: crypto.randomUUID() }));
  const base = newTrack('instrument', project.tracks.length, track.name.slice(0, 490) + ' · MIDI');
  const destination: Track = {
    ...base,
    channels: track.channels,
    mix: track.mix,
    output: track.output,
    sends: track.sends,
    solo: track.solo,
    instrument: { ...track.instrument, notes },
  };
  let index = 2;
  while (project.tracks.some((t) => t.name === destination.name)) destination.name = base.name + ' ' + index++;
  commit('Print MIDI to new track', (p) =>
    addTrack(
      changeTrack(p, track.id, {
        mute: true,
        solo: false,
        // An active mute curve takes precedence over the button. In that
        // case the printed copy owns the original mute and solo curves.
        ...((track.mix.curves.mute?.length || track.mix.curves.solo?.length) && {
          mix: { ...track.mix, curves: { ...track.mix.curves, mute: [], solo: [] } },
        }),
      }),
      destination,
    ),
  );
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
  editDevice(track, 'chords', { progression: p });
}
