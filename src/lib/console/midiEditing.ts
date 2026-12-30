import { pulse } from './tempo';
import { addTrack, changeTrack, newTrack, clamp, type Project, type Track } from './model';
import { noteSummary, noteLimit, expressionLimit } from './instrument';
import { omitLanes } from './midiLanes';
import { generateSparks } from './sparks';
import { performedNotes, sequenceNotes, type Melody } from './midiDevices';

export function guideFor(t: Track, m: Melody): Partial<Melody> {
  const c = t.midiDevices.chords,
    p = c.progression;
  const length = p.beats * p.degrees.length;
  const division =
    [4, 3, 2, 1].find((n) => n <= m.division && Number.isInteger(n * length) && n * length <= 64) ?? m.division;
  return {
    guide: { name: t.name.slice(0, 140), degrees: p.degrees, beats: p.beats, start: p.start },
    start: p.start,
    repeats: p.repeats,
    scale: c.scale,
    root: clamp(Math.floor(m.root / 12) * 12 + c.key, 24, 96),
    division,
    tokens: new Array(clamp(Math.round(division * length), 4, 64)).fill(0),
  };
}
export function compose(m: Melody, track: Track, project: Project) {
  const bpm=pulse(project), beats=project.beats;
  const seq = track.midiDevices?.sequence;
  const prompt =
    m.prompt === 'sequence' && seq
      ? sequenceNotes({ ...seq, repeats: 1 }, bpm)
      : m.prompt === 'recorded'
        ? track.instrument.notes
        : [];
  return generateSparks(m, bpm, beats, prompt);
}

export function printLimitFor(track: Track, project: Project) {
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
export function printPerformanceTo(track: Track, project: Project) {
  const notes = performedNotes(track, project).map((n) => ({ ...n, id: crypto.randomUUID() }));
  const base = newTrack('instrument', project.tracks.length, track.name.slice(0, 490) + ' · MIDI');
  const destination: Track = {
    ...base,
    channels: track.channels,
    mix: omitLanes(track.mix, 'midi.'),
    output: track.output,
    sends: track.sends,
    solo: track.solo,
    instrument: { ...track.instrument, notes },
  };
  let index = 2;
  while (project.tracks.some((t) => t.name === destination.name)) destination.name = base.name + ' ' + index++;
  const result = addTrack(
    changeTrack(project, track.id, {
      mute: true,
      solo: false,
      // An active mute curve takes precedence over the button. In that
      // case the printed copy owns the original mute and solo curves.
      ...((track.mix.curves.mute?.length || track.mix.curves.solo?.length) && {
        mix: { ...track.mix, curves: { ...track.mix.curves, mute: [], solo: [] } },
      }),
    }),
    destination,
  );
  return { project: result, destination };
}
