import { editFolder, getFolder } from './folders';
import { followPlacements, takeTempo } from './tempoEdit';
import { AutomationRecorder, type AutomationSession } from './automationRecorder';
import { displayedTracks } from './trackLayout';
import type { CurveSelection } from './curveSelection';
import type { DrawTool } from './curveEdit';
import type { RegionCopy, TrackRegion } from './regions';
import { create } from 'zustand';
import { useAppStore, type AppState } from '../../store';
import { sessionPlan } from './graph';
import { newInstrument } from './instrument';
import { addVideo, removeVideo } from './video';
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

type Focus = { track: string; selected: string[]; region?: TrackRegion; pointSelection?: CurveSelection };
type Entry = Focus & { project: Project; label: string };
export type TrackView = 'arrange' | 'automation' | 'stretch';
type LaneTools = { mode?: TrackView; drawing?: DrawTool; automationTool?: DrawTool | 'select'; stretchClip?: string };
type ConsoleState = Focus &
  AutomationSession & {
    // Editing tools belong to the open session, outside audio history and project exports.
    laneTools: Record<string, LaneTools>;
    project: Project;
    library: Library;
    duration: number;
    before: Entry[];
    after: Entry[];
    gesture?: string;
    clipboard: Clip[] | RegionCopy | null;
    automation: Record<string, Automation>;
    listen: string;
    title: string;
    dirty: boolean;
  };
// Projects are immutable. Only a fresh workspace owns this empty project.
// A saved template can also have just one master strip and no recordings.
const emptyProject = newProject();
export function isEmptySession(s: ConsoleState) {
  return s.project === emptyProject && !s.library.size && !s.dirty && !s.gesture && !s.before.length && !s.after.length;
}
function initial(): ConsoleState {
  return {
    project: emptyProject,
    library: new Map(),
    duration: 0,
    before: [],
    after: [],
    track: MASTER,
    region: undefined,
    pointSelection: undefined,
    selected: [],
    clipboard: null,
    automation: {},
    laneTools: {},
    modes: {},
    writing: {},
    rolling: false,
    listen: MASTER,
    title: 'Session',
    dirty: false,
  };
}
export const useConsole = create<ConsoleState>(() => initial());
export const session = useConsole.getState;
// Curve focus and clip/region focus are mutually exclusive. Do this in
// the same state transition so no shortcut can act on a hidden selection.
type Update = Partial<ConsoleState> | ((s: ConsoleState) => Partial<ConsoleState>);
export function setSession(next: ConsoleState, replace: true): void;
export function setSession(next: Update): void;
export function setSession(next: Update, replace?: true) {
  if (replace) {
    recorder.reset();
    return useConsole.setState(next as ConsoleState, true);
  }
  const s = session();
  const patch = typeof next === 'function' ? next(s) : next;
  if (patch.project && patch.project !== s.project) Object.assign(patch, recorder.rebase(patch.project));
  const range = 'pointSelection' in patch ? patch.pointSelection : s.pointSelection;
  if (range) {
    const id = range.track;
    const tool = (patch.laneTools ?? s.laneTools)[id];
    if (
      (patch.track ?? s.track) !== id ||
      patch.selected?.length ||
      patch.region ||
      (tool?.mode && tool.mode !== 'automation') ||
      (patch.automation ?? s.automation)[id] !== range.key
    ) {
      return useConsole.setState({ ...patch, pointSelection: undefined });
    }
  }
  useConsole.setState(patch);
}

export function trackView(track: Pick<Track, 'id' | 'kind'>, tools: ConsoleState['laneTools']) {
  return tools[track.id]?.mode ?? (track.kind === 'audio' || track.kind === 'instrument' ? 'arrange' : 'automation');
}
export function setLaneTools(id: string, patch: LaneTools) {
  setSession((s) => ({ laneTools: { ...s.laneTools, [id]: { ...s.laneTools[id], ...patch } } }));
}

function reconcile(project: Project, library: Library, s: ConsoleState, focus: Focus = s) {
  const plan = sessionPlan(project, library, 48000);
  const exists = (id: string) => project.tracks.some((t) => t.id === id);
  const ids = project.clips === s.project.clips ? null : new Set(project.clips.map((c) => c.id));
  return {
    project,
    library,
    duration: plan.frames / plan.rate,
    track: exists(focus.track) ? focus.track : MASTER,
    region: focus.region?.tracks.every(exists) ? focus.region : undefined,
    pointSelection: focus.pointSelection && exists(focus.pointSelection.track) ? focus.pointSelection : undefined,
    selected: ids ? focus.selected.filter((id) => ids.has(id)) : focus.selected,
    listen: exists(s.listen) ? s.listen : MASTER,
  };
}

// One undo entry per gesture. Session history contains only immutable
// arrangements. Closing a source always releases its audio and its history.
export function commit(label: string, update: (p: Project) => Project, gesture?: string) {
  const current = session().project;
  const project = update(current);
  if (current === project) return;
  let aligned: Project;
  try {
    aligned = followPlacements(current, project, session().library);
  } catch (e) {
    useAppStore.getState().setProcessingWarning((e as Error).message);
    return;
  }
  storeEdit(aligned, label, gesture);
}
function storeEdit(project: Project, label: string, gesture?: string, extra?: Partial<AutomationSession>) {
  const s = session();
  const before =
    gesture && gesture === s.gesture
      ? s.before
      : [
          ...s.before.slice(-79),
          {
            project: s.project,
            selected: s.selected,
            track: s.track,
            region: s.region,
            pointSelection: s.pointSelection,
            label,
          },
        ];
  setSession({ ...reconcile(project, s.library, s), gesture, before, after: [], dirty: true, ...extra });
}

export const recorder = new AutomationRecorder(session, setSession, (next, project, limited) => {
  if (project === session().project) setSession(next);
  else storeEdit(project, 'Record automation', undefined, next);
  if (limited)
    useAppStore
      .getState()
      .setProcessingWarning(
        'A lane reached 50,000 points. Some automation could not be retained. Existing points outside the pass were protected.',
      );
});
export function finishChange() {
  if (session().gesture) setSession({ gesture: undefined });
}
export function history(step: -1 | 1) {
  const current = session();
  if (current.rolling) {
    recorder.finish(true);
    // An untouched, constant Write pass can reduce to the original
    // project. Its Undo button must not undo the previous unrelated edit.
    if (current.monitor && (step > 0 || session().project === current.project)) return;
  }
  const s = session(),
    undo = step < 0;
  const queue = undo ? s.before : s.after;
  const next = queue.at(-1);
  if (!next) return;
  const entry = {
    project: s.project,
    selected: s.selected,
    track: s.track,
    region: s.region,
    pointSelection: s.pointSelection,
    label: next.label,
  };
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
  if ('fadeIn' in patch && !('fadeInPhase' in patch)) patch = { ...patch, fadeInPhase: undefined };
  if ('fadeOut' in patch && !('fadeOutPhase' in patch)) patch = { ...patch, fadeOutPhase: undefined };
  commit('Edit clip', (p) => ({ ...p, clips: p.clips.map((c) => (c.id === id ? { ...c, ...patch } : c)) }), gesture);
}
export function insertTrack(kind: Exclude<Track['kind'], 'master'>) {
  return insertTracks(kind, 1)[0];
}

// A batch is one operation even when it creates several independent patches.
export function insertTracks(
  kind: Exclude<Track['kind'], 'master'>,
  count: number,
  channels?: 1 | 2,
  name = '',
  preset?: string,
  sampler?: Pick<Track['instrument'], 'sample' | 'sampler'>,
  folder?: string,
) {
  const { tracks } = session().project;
  if (!Number.isInteger(count) || count < 1 || count > 64 || tracks.length + count > 512) return [];
  const used = new Set(tracks.map((t) => t.name));
  let index = tracks.filter((t) => t.kind === kind).length;
  const stem = name.trim().slice(0, 480);
  const items = Array.from({ length: count }, (_, i) => {
    const track = newTrack(kind, ++index);
    const base = stem || track.name.replace(/ \d+$/, '');
    let suffix = stem ? i + 1 : index;
    if (stem) track.name = count === 1 ? stem : stem + ' ' + suffix;
    while (used.has(track.name)) track.name = base + ' ' + ++suffix;
    used.add(track.name);
    if (channels) {
      track.channels = channels;
      if (kind === 'audio') track.input = channels === 1 ? '0' : 'auto';
    }
    if (kind === 'instrument' && preset) track.instrument = newInstrument(preset);
    if (kind === 'instrument' && sampler) track.instrument = { ...track.instrument, ...sampler };
    return track;
  });
  commit(count === 1 ? 'Add ' + kind : 'Add ' + count + ' ' + kind + ' tracks', (p) => {
    const project = items.reduce(addTrack, p);
    if (!folder) return project;
    const group = getFolder(p, folder);
    return editFolder(project, folder, { members: [...group.members, ...items.map((t) => t.id)], collapsed: false });
  });
  setSession({ track: items[0].id, selected: [], region: undefined });
  return items;
}
export function placeClip(clip: Clip, label = 'Add clip') {
  commit(label, (p) => ({ ...p, clips: [...p.clips, clip] }));
  setSession({ selected: [clip.id], track: clip.track });
}
export function clearProject() {
  setSession(initial(), true);
}
export function restoreProject(project: Project, title: string) {
  const s = session();
  const empty = initial();
  // Start with an actual take in focus, so its timing/piano controls
  // are accessible without first changing a pin or adding a point.
  const order = displayedTracks(project);
  const first = order.find((t) => t.kind === 'audio' || t.kind === 'instrument') ?? order[0];
  const clip = project.clips.find((c) => c.track === first.id);
  const focus = { track: first.id, selected: clip ? [clip.id] : [] };
  setSession({ ...empty, ...reconcile(project, s.library, empty, focus), title }, true);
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
    const picture = print ? undefined : (doc.video ?? undefined);
    // Alternate soundtracks can start at different packet timestamps.
    // Keep the independent picture's original clock, clip and thumbnails.
    const video = picture && picture.file === old?.video?.file ? old.video : picture;
    if (old && old.buffer === audio.audioBuffer && old.print === print && old.name === name && old.video === video) {
      library.set(id, old);
      continue;
    }
    changed = true;
    const media = {
      id,
      name,
      color,
      video,
      buffer: audio.audioBuffer,
      version: audio.operation?.id ?? crypto.randomUUID(),
      print,
    };
    library.set(id, media);
    if (old?.video && old.video !== video) {
      project = removeVideo(project, id);
      closed = true;
    }
    if (video && old?.video !== video)
      project = addVideo(project, id, video, audio.audioBuffer.duration, placement?.time ?? 0);
    if (!old && !print) {
      const lane = project.tracks.find((t) => t.kind === 'audio' && t.id === placement?.lane);
      const track = lane ?? newTrack('audio', id + 1, stripExtension(name), color, id);
      if (!lane) project = addTrack(project, track);
      const clip = newClip(track.id, id, placement?.time ?? 0);
      if (placement && !placement.dropped && lane?.followTempo)
        clip.takeTempo = takeTempo(project, lane.followTempo, clip.start, media.buffer.duration);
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
        if (t)
          project = changeTrack(project, t.id, {
            edited: undefined,
            live: false,
            ...(!t.instrument && { warp: undefined }),
          });
      } else {
        closed = true;
        project = removeVideo(project, old.id);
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
  if (added && !recorded) {
    try {
      project = followPlacements(s.project, project, library);
    } catch (e) {
      useAppStore.getState().setProcessingWarning((e as Error).message);
    }
  }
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
                region: s.region,
                pointSelection: s.pointSelection,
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
    now.video !== prev.video ||
    now.currentHistoryIndex !== prev.currentHistoryIndex
  )
    syncSources(now);
});
