import { create } from 'zustand';
import { useAppStore, type AppState } from '../../store';
import { sessionPlan } from './graph';
import {
  MASTER,
  addTrack,
  newProject,
  newClip,
  newTrack,
  changeTrack,
  removeTrack,
  stripExtension,
  stripFor,
  editedSource,
  punchLane,
  type Library,
  type Project,
  type Track,
  type Clip,
  type Strip,
  type Automation,
} from './model';

type Focus = { track: string; selected: string[] };
type Entry = Focus & { project: Project; label: string };
type ConsoleState = Focus & {
  project: Project;
  library: Library;
  duration: number;
  before: Entry[];
  after: Entry[];
  gesture?: string;
  clipboard: Clip[] | null;
  automation: Record<string, Automation>;
  listen: string;
  title: string;
  dirty: boolean;
};
function initial(): ConsoleState {
  return {
    project: newProject(),
    library: new Map(),
    duration: 0,
    before: [],
    after: [],
    track: MASTER,
    selected: [],
    clipboard: null,
    automation: {},
    listen: MASTER,
    title: 'Session',
    dirty: false,
  };
}
export const useConsole = create<ConsoleState>(() => initial());
export const session = useConsole.getState;
export const setSession = useConsole.setState;

function reconcile(project: Project, library: Library, s: ConsoleState, focus: Focus = s) {
  const plan = sessionPlan(project, library, 48000);
  const exists = (id: string) => project.tracks.some((t) => t.id === id);
  const ids = project.clips === s.project.clips ? null : new Set(project.clips.map((c) => c.id));
  return {
    project,
    library,
    duration: plan.frames / plan.rate,
    track: exists(focus.track) ? focus.track : MASTER,
    selected: ids ? focus.selected.filter((id) => ids.has(id)) : focus.selected,
    listen: exists(s.listen) ? s.listen : MASTER,
  };
}

// One undo entry per gesture. Session history contains only immutable
// arrangements. Closing a source always releases its audio and its history.
export function commit(label: string, update: (p: Project) => Project, gesture?: string) {
  const s = session();
  const project = update(s.project);
  if (s.project === project) return;
  const before =
    gesture && gesture === s.gesture
      ? s.before
      : [...s.before.slice(-79), { project: s.project, selected: s.selected, track: s.track, label }];
  setSession({ ...reconcile(project, s.library, s), gesture, before, after: [], dirty: true });
}
export function finishChange() {
  if (session().gesture) setSession({ gesture: undefined });
}
export function history(step: -1 | 1) {
  const s = session(),
    undo = step < 0;
  const queue = undo ? s.before : s.after;
  const next = queue.at(-1);
  if (!next) return;
  const entry = { project: s.project, selected: s.selected, track: s.track, label: next.label };
  setSession({
    ...reconcile(next.project, s.library, s, next),
    before: undo ? queue.slice(0, -1) : [...s.before, entry],
    after: undo ? [...s.after, entry] : queue.slice(0, -1),
    gesture: undefined,
    dirty: true,
  });
}
export function change(id: string, delta: Partial<Track>, label = 'Edit channel', gesture?: string) {
  commit(label, (p) => changeTrack(p, id, delta), gesture);
}
export function mix(id: string, delta: Partial<Strip>, gesture?: string) {
  const { project, library } = session();
  const t = project.tracks.find((t) => t.id === id);
  if (!t) return;
  const next = { ...stripFor(t, library), ...delta };
  change(id, editedSource(t, library) ? { edited: next } : { mix: next }, 'Adjust ' + t.name, gesture);
}
export function updateClip(id: string, patch: Partial<Clip>, gesture?: string) {
  commit('Edit clip', (p) => ({ ...p, clips: p.clips.map((c) => (c.id === id ? { ...c, ...patch } : c)) }), gesture);
}
export function insertTrack(kind: Exclude<Track['kind'], 'master'>) {
  const track = newTrack(kind, session().project.tracks.filter((t) => t.kind === kind).length + 1);
  commit('Add ' + kind, (p) => addTrack(p, track));
  setSession({ track: track.id, selected: [] });
  return track;
}
export function placeClip(clip: Clip, label = 'Add clip') {
  commit(label, (p) => ({ ...p, clips: [...p.clips, clip] }));
  setSession({ selected: [clip.id], track: clip.track });
}
export function restoreProject(project: Project, title: string) {
  const s = session();
  const empty = initial();
  setSession({ ...empty, ...reconcile(project, s.library, empty), title }, true);
}
export function syncSources(app: AppState) {
  const s = session();
  // Closing the last file should leave the independent mixer intact. A
  // session can have armed lanes, returns and routing with no audio at all.
  if (!app.recordings.length && !s.library.size) return;
  const library: Library = new Map();
  let project = s.project;
  let changed = false;
  let closed = false;
  let recorded = false;
  let dirty = s.dirty;
  let added: Focus;
  for (const recording of app.recordings) {
    const { id, color, name, consolePrint: print, placement } = recording;
    const doc = recording.parked ?? app;
    const audio = doc.audioHistory[doc.currentHistoryIndex];
    if (!audio) continue;
    const old = s.library.get(id);
    if (old && old.buffer === audio.audioBuffer && old.print === print && old.name === name) {
      library.set(id, old);
      continue;
    }
    changed = true;
    const media = {
      id,
      name,
      color,
      buffer: audio.audioBuffer,
      version: audio.operation?.id ?? crypto.randomUUID(),
      print,
    };
    library.set(id, media);
    if (!old && !print) {
      const lane = project.tracks.find((t) => t.kind === 'audio' && t.id === placement?.lane);
      const track = lane ?? newTrack('audio', id + 1, stripExtension(name), color, id);
      if (!lane) project = addTrack(project, track);
      const clip = newClip(track.id, id, placement?.time ?? 0);
      project =
        lane && placement?.replace
          ? punchLane(
              project,
              s.library,
              lane.id,
              clip.start,
              clip.start + media.buffer.duration,
              placement.crossfade,
              clip,
            )
          : { ...project, clips: [...project.clips, clip] };
      added ??= { track: track.id, selected: [clip.id] };
      if (placement) {
        dirty = true;
        recorded ||= !placement.dropped;
      }
    } else if (old && old.version !== media.version) {
      dirty = true;
      if (print && print.base !== media.version) {
        const t = project.tracks.find((t) => t.id === print.track);
        if (t?.live) project = changeTrack(project, t.id, { live: false });
      }
    }
  }
  for (const old of s.library.values())
    if (!library.has(old.id)) {
      changed = true;
      if (old.print) {
        const t = project.tracks.find((t) => t.id === old.print.track);
        if (t) project = changeTrack(project, t.id, { edited: undefined, live: false });
      } else {
        closed = true;
        project = { ...project, clips: project.clips.filter((c) => c.source !== old.id) };
        for (const t of project.tracks)
          if (t.source === old.id) {
            project =
              t.armed || project.clips.some((c) => c.track === t.id)
                ? changeTrack(project, t.id, { source: undefined })
                : removeTrack(project, t.id);
          }
      }
    }
  if (!changed) return;
  if (!library.size) {
    // A plain Editor-only session can be discarded without prompting on
    // the next navigation. Clear every reference to the closed documents.
    const empty = initial();
    const reusable = project.tracks.length > 1 || JSON.stringify(project) !== JSON.stringify(empty.project);
    setSession(
      reusable ? { ...empty, ...reconcile(project, library, empty), title: s.title, dirty: true } : empty,
      true,
    );
    return;
  }
  // An overdub on multiple armed lanes is one undo step. Removing its
  // placements never closes the captured documents in the Editor.
  const remember = added && (dirty || s.library.size || s.before.length);
  setSession({
    ...reconcile(project, library, s),
    ...added,
    dirty,
    ...(closed
      ? { before: [], after: [], gesture: undefined, clipboard: null }
      : remember
        ? {
            before: [
              ...s.before.slice(-79),
              {
                project: s.project,
                selected: s.selected,
                track: s.track,
                label: recorded ? 'Record take' : 'Add files',
              },
            ],
            after: [],
            gesture: undefined,
          }
        : {}),
  });
}

syncSources(useAppStore.getState());
useAppStore.subscribe((now, prev) => {
  if (
    now.recordings !== prev.recordings ||
    now.audioHistory !== prev.audioHistory ||
    now.currentHistoryIndex !== prev.currentHistoryIndex
  )
    syncSources(now);
});
