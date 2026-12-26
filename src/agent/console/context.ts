import { recorder, session, useConsole, commit } from '../../lib/console/session';
import { useStudio } from '../../lib/console/actions';
import { transport } from '../../lib/console/transport';
import { trackPosition } from '../../lib/console/automationTake';
import { displayedTracks } from '../../lib/console/trackLayout';
import { sessionPlan } from '../../lib/console/graph';
import { type Project, type Library, type Track, type Strip, editedSource, changeTrack } from '../../lib/console/model';
import { check, get, type Job } from '../jobs';
import { update, type ReviewChange } from '../linkState';

export type Context = { project: Project; library: Library; aliases: Map<string, string> };
type Proposal = Context & { id: string; label: string; changes: ReviewChange[]; duration: number };
let staged: Proposal | undefined;
let revision: string = crypto.randomUUID();

export function discard() {
  if (staged) {
    staged = undefined;
    update({ consoleReview: undefined });
  }
}
// A transport tick or a focus change never spoils a review. A new PCM
// revision, an undo, or any change to the arrangement always does.
useConsole.subscribe((s, old) => {
  if (s.project !== old.project || s.library !== old.library) {
    revision = crypto.randomUUID();
    discard();
  }
});
export function liveRevision() {
  return revision;
}
export function guard(expected?: string) {
  check(
    expected === undefined || expected === revision,
    'Console changed. Read console_state before continuing.',
    'STALE_REVISION',
  );
}
export function editable(playbackOnly = false, allowFocus = false) {
  if (!playbackOnly && !allowFocus)
    check(!session().monitor, 'Pause Console playback to finish recording automation before editing.', 'BUSY');
  // The point form keeps a draft until Set point. Protect it just like a
  // drag so a collaborator cannot silently discard the local value.
  if (!playbackOnly && typeof document !== 'undefined')
    check(
      !document.querySelector('dialog.lane-menu[open] .lane-entry'),
      'Finish entering the automation point and retry.',
      'BUSY',
    );
  const t = transport();
  check(
    !t.midi &&
      ['playing', 'idle', 'paused'].includes(t.phase) &&
      !session().gesture &&
      !useStudio.getState().busy &&
      !get().isProcessing &&
      !get().editorHistory.gesture,
    'Finish the current edit, recording, or device setup and retry.',
    'BUSY',
  );
}
export function proposal(id: string) {
  check(
    staged && staged.id === id,
    'Console preview expired or replaced. Read console_state and prepare it again.',
    'STALE_PREVIEW',
  );
  return staged;
}
export function reviewInfo() {
  return staged
    ? { previewId: staged.id, label: staged.label, operations: staged.changes.length, duration: staged.duration }
    : undefined;
}
export function read(
  query: { ifConsoleRevision?: string; previewId?: string; includePending?: boolean },
  onlyTrack?: string,
) {
  guard(query.ifConsoleRevision);
  const { project, library, duration } = session();
  const preview = query.previewId ? proposal(query.previewId) : undefined;
  check(!query.includePending || !preview, 'Choose a staged preview or the pending pass, not both.');
  const snapshot = query.includePending ? recorder.snapshot(onlyTrack) : undefined;
  return {
    revision,
    project: preview?.project ?? snapshot?.project ?? project,
    capturedAt: snapshot?.position,
    library,
    duration: preview?.duration ?? duration,
    aliases: new Map(preview?.aliases),
    previewId: preview?.id,
  };
}
export function publish(c: Context, label: string, changes: ReviewChange[], apply: boolean, rev: string, job: Job) {
  job.signal.throwIfAborted();
  guard(rev);
  editable();
  check(c.project !== session().project, 'This batch made no changes.');
  const aliases = Object.fromEntries(c.aliases);
  if (apply) {
    // Commit already validates the plan before publishing any session state.
    commit(label, () => c.project);
    return { revision, applied: true, label, duration: session().duration, aliases };
  }
  const plan = sessionPlan(c.project, c.library, 48000, 'preview');
  const duration = plan.frames / plan.rate;
  const id = crypto.randomUUID();
  staged = { project: c.project, library: c.library, aliases: c.aliases, id, label, changes, duration };
  // A proposed edit can be minutes from the current transport. Cue the
  // local A/B excerpt there without moving the user's actual playhead.
  const limit = Math.max(session().duration, duration);
  const cue = changes.find((v) => v.cueAt !== undefined && v.cueAt < limit)?.cueAt;
  const t = cue ?? transport().seconds;
  update({
    consoleReview: { id, label, duration, changes, sourceLength: session().duration, start: t < limit ? t : 0 },
  });
  return { revision, applied: false, previewId: id, label, duration, aliases };
}
export function bind(c: Context, alias: string | undefined, id: string) {
  if (!alias) return;
  check(!c.aliases.has(alias), 'Duplicate alias @' + alias + '.');
  c.aliases.set(alias, id);
}
export function findTrack(c: Context, ref: string) {
  const track = /^#[1-9]\d*$/.test(ref)
    ? displayedTracks(c.project)[Number(ref.slice(1)) - 1]
    : c.project.tracks[trackPosition(c.project, ref?.startsWith('@') ? c.aliases.get(ref.slice(1)) : ref)];
  check(track, 'Unknown Console track ' + ref + '. Use console_state.', 'NOT_FOUND');
  return track;
}
export function findClip(c: Context, ref: string) {
  const id = ref?.startsWith('@') ? c.aliases.get(ref.slice(1)) : ref;
  const clip = c.project.clips.find((v) => v.id === id);
  check(clip, 'Unknown clip ' + ref + '. Use console_state.', 'NOT_FOUND');
  return clip;
}
export function findSource(c: Context, id: number) {
  const source = c.library.get(id);
  check(source && !source.print, 'Choose an Editor source, not a Console print.', 'NOT_FOUND');
  return source;
}
export function instrument(c: Context, ref: string) {
  const t = findTrack(c, ref);
  check(t.instrument, 'Choose an instrument track.');
  return t as Track & Required<Pick<Track, 'instrument'>>;
}
export function setTrack(c: Context, t: Track, patch: Partial<Track>) {
  c.project = changeTrack(c.project, t.id, patch);
}
export function changedStrip(c: Context, t: Track, strip: Strip) {
  return editedSource(t, c.library) ? { edited: strip } : { mix: strip };
}
export function validRange(range: { start: number; end: number }) {
  check(range && range.end > range.start, 'Provide a range with end greater than start.');
  return range;
}
export function supplied(data: object) {
  return Object.keys(data).some((k) => data[k] !== undefined);
}
export function only(data: object, ...allow: string[]) {
  const extra = Object.keys(data).filter((k) => data[k] !== undefined && !allow.includes(k));
  check(!extra.length, 'Unexpected parameter ' + extra.join(', ') + ' for this operation.');
}
