import { useAppStore, type AppState, type AudioHistoryState } from '../store';
import { canUndo, canRedo } from '../lib/editorHistory';
import { editorDuration } from '../lib/processors/mixing';
import { stopLiveInput } from '../lib/audioSession';
import { importRecording } from '../lib/importAudio';
import { selectRecording, toggleAudioPlayback, seekPlaybackToProgress } from '../lib/useAudioPlayback';
import type { ImportedRecording } from '../lib/recordings';
import { playbackDb } from '../lib/loudnessMatch';
import type { Args } from './catalog';
import { get, check, status, lockEditor, type Job } from './jobs';
import { describeRegion } from './regions';
import { session as consoleSession } from '../lib/console/session';
import { liveRevision, editable, guard } from './console/context';
import { clearInvalidReview } from './linkState';

export const current = (s = get()) => s.audioHistory[s.currentHistoryIndex];
export function active() {
  const audio = current();
  check(audio, 'Open a recording first.', 'NO_AUDIO');
  return audio;
}
export function recording(track = get().activeRecording, s = get()) {
  check(s.recordings.length, 'Open a recording first.', 'NO_AUDIO');
  const item = s.recordings.find((r) => r.id === track);
  check(item, 'Recording not found. Read state for available IDs.', 'NOT_FOUND');
  const doc = track === s.activeRecording ? s : item.parked;
  return { item, doc, source: doc.audioHistory[doc.currentHistoryIndex] };
}
export const revision = (a: AudioHistoryState) => a?.operation?.id ?? null;

export type Edit = { audio: AudioHistoryState; options: Parameters<AppState['pushAudioHistory']>[1]; report?: object };
type Context = Pick<AppState, 'activeRecording' | 'selections' | 'selectionInverted' | 'documentId'>;
type Stage = Edit & Context & { id: string; source: AudioHistoryState };
let staged: Stage | undefined;
function same(source: AudioHistoryState, context: Context, s = get()) {
  return (
    context.documentId === s.documentId &&
    source === current(s) &&
    context.activeRecording === s.activeRecording &&
    context.selections === s.selections &&
    context.selectionInverted === s.selectionInverted
  );
}
// Never keep closed takes alive, even if an agent disconnects without discarding.
useAppStore.subscribe((s) => {
  if (staged && !same(staged.source, staged, s)) {
    staged = undefined;
    clearInvalidReview();
  }
});

function requireStage(id?: string) {
  check(
    staged && (!id || id === staged.id) && same(staged.source, staged),
    'Preview missing, replaced, or outdated. Render it again.',
    'STALE_PREVIEW',
  );
  return staged;
}
export function summary(audio: AudioHistoryState) {
  return {
    revision: revision(audio),
    operation: audio.operation?.type ?? null,
    duration: audio.duration,
    frames: audio.audioBuffer.length,
    sampleRate: audio.sampleRate,
    channels: audio.channels,
    sourceDepth: audio.sourceDepth,
  };
}
function previewInfo(p: Stage) {
  return { previewId: p.id, track: p.activeRecording, sourceRevision: revision(p.source), ...summary(p.audio) };
}

export async function stage(job: Job, render: (source: AudioHistoryState) => Promise<Edit>) {
  const s = get();
  const source = active();
  const { activeRecording, selections, selectionInverted, documentId } = s;
  const result = await lockEditor(() => render(source));
  job.signal.throwIfAborted();
  check(same(source, s), 'Audio or selection changed during rendering.', 'STALE_REVISION');
  staged = { ...result, activeRecording, selections, selectionInverted, documentId, id: crypto.randomUUID(), source };
  clearInvalidReview(staged.id);
  return { ...previewInfo(staged), report: staged.report };
}
export function apply({ previewId: id, copyName }: Args<'apply'>) {
  const p = requireStage(id);
  if (copyName) check(!/[/\\\x00-\x1f]/.test(copyName), 'Choose a display name without paths or control characters.');
  const s = get();
  s.setIsPlaying(false);
  s.setProcessorPanel(null);
  s.setActiveTab('edit');
  if (copyName) {
    // The new recording has its own undo stack. Both take references
    // share immutable source PCM until an edit changes a page.
    s.compareCopy({
      ...p.source,
      sourceFileName: copyName,
      operation: { type: 'load', id: crypto.randomUUID(), createdAt: Date.now() },
    });
  }
  s.pushAudioHistory(copyName ? { ...p.audio, sourceFileName: copyName } : p.audio, p.options);
  staged = undefined;
  return state();
}
export function discard(id: string) {
  requireStage(id);
  staged = undefined;
  clearInvalidReview();
  return { discarded: id };
}

type Target = Pick<Args<'audio'>, 'track' | 'version' | 'previewId'>;
export function resolve(target: Target) {
  const { item, doc } = recording(target.track);
  check(
    !target.previewId || target.version === 'current' || target.version === 'preview',
    'Cannot combine a preview ID with a historical version.',
  );
  const version = target.previewId ? 'preview' : target.version;
  let audio: AudioHistoryState;
  let options: Edit['options'];
  if (version === 'preview') {
    const p = requireStage(target.previewId);
    check(p.activeRecording === item.id, 'Preview belongs to another recording.');
    audio = p.audio;
    options = p.options;
  } else {
    const index = version === 'original' ? 0 : doc.currentHistoryIndex - (version === 'previous' ? 1 : 0);
    audio = doc.audioHistory[index];
    check(audio, 'No previous audio revision.', 'NOT_FOUND');
    if (version === 'original')
      check(
        audio.operation?.type === 'load' || (audio.operation?.type === 'stems' && !audio.operation.effect),
        'Original revision is no longer in history.',
        'NOT_FOUND',
      );
  }
  return { audio, doc, item, options, info: { track: item.id, version, ...summary(audio) } };
}

export function state(points = false, includeJob = false) {
  const s = get(),
    source = current(s);
  return {
    console: {
      revision: liveRevision(),
      tracks: consoleSession().project.tracks.length,
      duration: consoleSession().duration,
    },
    activeTrack: source ? s.activeRecording : null,
    revision: revision(source),
    tracks: s.recordings.map(({ id, label, name, color }) => {
      const { source, doc } = recording(id, s);
      return {
        id,
        label,
        name,
        color,
        ...summary(source),
        video: !!doc.video,
        volumeDb: doc.volumeDb,
        audioTracks: doc.audioTracks?.labels,
        selectedAudioTrack: doc.audioTracks?.selected,
        previousRevision: revision(doc.audioHistory[doc.currentHistoryIndex - 1]),
        revisionCount: doc.audioHistory.length,
      };
    }),
    selection: {
      inverted: s.selectionInverted,
      regions: source ? s.selections.map((r) => describeRegion(r, source, points)) : [],
    },
    comparison: s.comparison,
    playback: {
      playing: s.isPlaying,
      seconds: source ? (s.playheadProgress * editorDuration(s)) / 100 : 0,
      loop: s.isLooping,
      speed: s.speed,
      keepPitch: s.keepPitch,
      volumeDb: source ? playbackDb(s) : s.volumeDb,
      audition: s.audition ?? 'off',
    },
    history: { canUndo: canUndo(s), canRedo: canRedo(s) },
    preview: staged ? previewInfo(staged) : null,
    busy: s.isProcessing || !!s.editorHistory.gesture || (includeJob && !!status()),
    job: includeJob ? status() : null,
  };
}

export type ImportItem = { file: File; audioTrack?: number };
export async function openFiles(items: ImportItem[], job: Job) {
  check(
    items.length > 0 && items.every(({ file }) => file instanceof File && file.size > 0),
    'Provide nonempty local File objects.',
  );
  editable();
  const s = get();
  if (items.some(({ file }) => /\.xpectrum$/i.test(file.name))) {
    const { openProject } = await import('./console/documents');
    await openProject(
      items.map((v) => v.file),
      job,
    );
    return state();
  }
  const rev = liveRevision();
  check(consoleSession().project.tracks.length + items.length <= 512, 'Maximum 512 Console tracks.');
  const isMidi = ({ file }: ImportItem) => /\.midi?$/i.test(file.name);
  const midi = items.filter(isMidi);
  items = items.filter((v) => !isMidi(v));
  const importer = midi.length ? await import('./console/documents') : undefined;
  stopLiveInput();
  const results: ImportedRecording[] = [];
  await lockEditor(async () => {
    const tracks = await importer?.loadMidi(
      midi.map((v) => v.file),
      job,
    );
    for (const [i, { file, audioTrack }] of items.entries()) {
      job.signal.throwIfAborted();
      results.push(
        await importRecording(
          file,
          (label) => {
            const update = (n: number) => job.update((i + n) / items.length, label);
            update(0);
            return { signal: job.signal, update };
          },
          audioTrack,
        ),
      );
    }
    job.signal.throwIfAborted();
    check(s.documentId === get().documentId, 'Document changed while opening files.', 'STALE_REVISION');
    guard(rev);
    if (results.length) s.openFiles(results);
    if (tracks?.length) importer.insertMidi(tracks);
  });
  return state();
}
export function localFile(input: { name: string; mime?: string; base64: string }) {
  const { name, mime, base64 } = input;
  let bytes: string;
  try {
    bytes = atob(base64);
  } catch {
    check(false, 'Invalid base64 file data.');
  }
  const data = new Uint8Array(bytes.length);
  for (let i = 0; i < data.length; i++) data[i] = bytes.charCodeAt(i);
  return new File([data], name, { type: mime ?? '' });
}

export async function importBytes(args: Args<'open'>, job: Job) {
  check(
    args.files.reduce((n, f) => n + ('base64' in f ? f.base64.length : 0), 0) <= 32 * 1024 * 1024,
    'Base64 batch limit is 24 MiB decoded. Use xpectrum.open(File[]) for large recordings.',
  );
  const items = args.files.map((input) => {
    if ('fromTrack' in input) {
      const sources = recording(input.fromTrack).doc.audioTracks;
      check(
        sources && input.audioTrack < sources.labels.length,
        'Choose a soundtrack from state.tracks[].audioTracks.',
      );
      return { file: sources.file, audioTrack: input.audioTrack };
    }
    return { file: localFile(input), audioTrack: input.audioTrack };
  });
  return openFiles(items, job);
}
export function focus(id: number) {
  recording(id);
  selectRecording(id);
  check(get().activeRecording === id, 'Could not focus track.', 'BUSY');
  return state();
}
export function closeTrack({ track, discardEdits }: Args<'close'>) {
  const s = get();
  check(s.activeRecording === track, 'Focus this recording first.', 'STALE_REVISION');
  check(
    discardEdits || (!canUndo(s) && !canRedo(s) && s.audioHistory.length === 1 && !staged),
    'Closing would discard history or a preview. Export first or explicitly confirm discardEdits.',
    'HAS_EDITS',
  );
  s.closeAudioDocument();
  return state();
}
export function history({ action, steps }: Args<'history'>) {
  active();
  const stack = action === 'undo' ? 'past' : 'future';
  check(get().editorHistory[stack].length >= steps, 'Too few history entries for this action.');
  for (let i = 0; i < steps; i++) get()[action]();
  return state();
}
export async function transport(v: Args<'transport'>) {
  active();
  const s = get(),
    duration = editorDuration(s);
  check(v.action !== 'seek' || v.seconds !== undefined, 'Seek requires seconds.');
  check(v.seconds === undefined || v.seconds <= duration, 'Time exceeds recording duration.');
  check(!v.audition || v.audition === 'off' || s.selections.length, 'Draw a selection to audition.');
  if (v.action === 'pause' && s.isPlaying) toggleAudioPlayback();
  if (v.speed !== undefined) s.setSpeed(v.speed);
  if (v.keepPitch !== undefined) s.setKeepPitch(v.keepPitch);
  if (v.loop !== undefined && v.loop !== s.isLooping) s.toggleLoop();
  if (v.volumeDb !== undefined) s.setVolumeDb(v.volumeDb);
  if (v.audition && v.audition !== (s.audition ?? 'off'))
    s.toggleAudition(v.audition === 'off' ? s.audition : v.audition);
  if (v.seconds !== undefined) await seekPlaybackToProgress((v.seconds * 100) / duration);
  if (v.action === 'play' && !get().isPlaying) toggleAudioPlayback();
  return state().playback;
}
