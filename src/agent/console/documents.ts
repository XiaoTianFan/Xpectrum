import type { Args } from '../catalog';
import { check, get, lockEditor, type Job } from '../jobs';
import { editable, findTrack, guard, read, liveRevision } from './context';
import { GrowingSpectrum } from '../../lib/audioEngine';
import { buildPlan, revisionOf } from '../../lib/console/graph';
import { analyze } from '../../lib/console/documents';
import { renderChannel } from '../../lib/console/prepare';
import { readMidi, midiFileLimit } from '../../lib/console/midiFile';
import { session, commit, setSession, restoreProject } from '../../lib/console/session';
import { addTrack, stripExtension, newTrack, printFor, type Track } from '../../lib/console/model';
import { levels, mixRate, seek } from '../../lib/console/transport';
import { readArchive } from '../../lib/console/project';
import { navigate } from '../../lib/console/actions';

export async function openProject(files: File[], job: Job) {
  editable();
  const { project, library, dirty, before, after, gesture } = session();
  check(
    files.length === 1 &&
      !get().recordings.length &&
      !library.size &&
      project.tracks.length === 1 &&
      !dirty &&
      !gesture &&
      !before.length &&
      !after.length,
    'Open one .xpectrum project in a new, empty tab. Existing work will not be replaced.',
  );
  const rev = liveRevision();
  const {
    title,
    project: next,
    imports,
  } = await lockEditor(() => readArchive(files[0], job.signal, (n) => job.update(n, 'Opening session')));
  job.signal.throwIfAborted();
  guard(rev);
  editable();
  levels.clear();
  get().openFiles(imports);
  restoreProject(next, title);
  seek(0);
  navigate('console');
}
export async function loadMidi(files: File[], job: Job) {
  const tracks: Track[] = [];
  for (const [i, file] of files.entries()) {
    job.signal.throwIfAborted();
    check(file.size <= midiFileLimit, 'Choose MIDI files up to 8 MiB.');
    const t = newTrack('instrument', session().project.tracks.length + i, stripExtension(file.name));
    t.instrument.notes = readMidi(new Uint8Array(await file.arrayBuffer()));
    tracks.push(t);
  }
  return tracks;
}
export function insertMidi(tracks: Track[]) {
  if (!tracks.length) return;
  commit('Import MIDI', (p) => tracks.reduce(addTrack, p));
  setSession({ track: tracks[0].id, selected: [], region: undefined });
}
export async function print(a: Args<'console_print'>, job: Job) {
  editable();
  const c = read(a);
  const t = findTrack(c, a.track);
  check(t.kind !== 'audio', 'Choose an instrument, bus, aux or master. Use console_export for an audio stem.');
  const old = printFor(t, c.library);
  const app = get();
  const doc = old && (app.recordings.find((r) => r.id === old.id)?.parked ?? app);
  const plan = buildPlan(c.project, c.library, mixRate(), t.id);
  const version = revisionOf(plan, c.library, t.id);
  if (old) {
    check(
      !old.print.edited &&
        old.version === old.print.base &&
        doc.audioHistory.length === 1 &&
        !t.edited &&
        (!t.warp || !!t.instrument),
      'This output already has Editor work. Use console_export or close the print in the Editor.',
      'CONFLICT',
    );
    if (old.print.revision === version)
      return { revision: c.revision, track: t.id, source: old.id, duration: old.buffer.duration, reused: true };
  }
  check(plan.frames, 'Place audio or MIDI on the timeline first.');
  const audio = await lockEditor(async () => {
    const growing = new GrowingSpectrum();
    const result = await renderChannel(
      plan,
      c.library,
      t.id,
      job.signal,
      (f) => job.update(f * 0.8, 'Rendering ' + t.name),
      undefined,
      growing,
    );
    return analyze(
      result.audio,
      t.name + '.wav',
      job.signal,
      (f) => job.update(0.8 + f * 0.2, 'Drawing spectrum'),
      growing,
    );
  });
  job.signal.throwIfAborted();
  guard(c.revision);
  editable();
  check(get().documentId === app.documentId, 'The Editor changed while rendering.', 'STALE_REVISION');
  if (old) app.switchRecording(old.id);
  app.openFiles([{ audio, consolePrint: { track: t.id, base: audio.operation.id, revision: version } }], !!old);
  return {
    revision: liveRevision(),
    track: t.id,
    source: get().activeRecording,
    duration: audio.duration,
    reused: false,
  };
}
