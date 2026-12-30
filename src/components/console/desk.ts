import { parentOf } from '../../lib/console/folderOrder';
import { editFolder } from '../../lib/console/folders';
import { pulse, afterBeats } from '../../lib/console/tempo';
import { pointShortcut } from './automationEdit';
import { displayedTracks } from '../../lib/console/trackLayout';
import { hasScore, studyTime } from '../../lib/console/demoScore';
import type { noteBounds } from '../../lib/console/midiNotes';
import { splitRegion, pasteRegion, type TrackRegion } from '../../lib/console/regions';
import type { InsertId } from '../../lib/console/rack';
import { create } from 'zustand';
import { useAppStore } from '../../store';
import {
  clamp,
  clipLength,
  editedSource,
  maxTime,
  newClip,
  snapped,
  splitClip,
  type Clip,
} from '../../lib/console/model';
import {
  commit,
  history,
  insertTrack,
  placeClip,
  session,
  setSession,
  useConsole,
  setLaneTools,
  type TrackView,
} from '../../lib/console/session';
import { popup, useStudio } from '../../lib/console/actions';
import type { Unit } from './midiDeviceEdit';
import { recordingPhase, seek, transport } from '../../lib/console/transport';
import { toggleMidiTake } from '../../lib/console/midiPerformance';

export type Pane = 'both' | 'timeline' | 'mixer';
export type Region = TrackRegion;
export type InspectorSection = 'Channel' | 'Sends' | 'Inserts' | 'Automation';
type Desk = {
  pane: Pane;
  bottom: 'mixer' | 'piano' | 'inserts';
  railWidth?: number;
  keys: boolean;
  keysHeight?: number;
  rowHeight?: number;
  rowResize?: { id: string | number; height: number };
  regionTool: boolean;
  reveal?: string;
  frameTime?: number;
  revealPhrase?: { track: string } & ReturnType<typeof noteBounds>;
  matching?: boolean;
  sourceLane?: { id: string; key: string };
  device?: { id: string; unit: Unit | 'instrument' };
  ratio: number;
  zoom: number;
  offset: number;
  follow: boolean;
  grid: 'time' | 'bars';
  showOutputs: boolean;
  inspector?: { id: string; section: InspectorSection; insert?: InsertId };
  detail?: string;
  selectedMarker?: string;
  multiple: boolean;
  loopDialog: boolean;
};
export const useDesk = create<Desk>(() => ({
  pane: 'both',
  bottom: 'mixer',
  keys: true,
  regionTool: false,
  ratio: 0.4,
  zoom: 1,
  offset: 0,
  follow: true,
  grid: 'time',
  showOutputs: true,
  multiple: false,
  loopDialog: false,
}));
export const desk = useDesk.getState;
export const adjust = useDesk.setState;
// The timeline owns point keyboard commands. A hidden selection must
// never intercept Delete or an arrow key in the mixer or piano roll.
useDesk.subscribe((state, before) => {
  if (state.pane === before.pane && state.showOutputs === before.showOutputs) return;
  const { pointSelection, project } = session();
  if (!pointSelection) return;
  const source = project.tracks.find((t) => t.id === pointSelection.track);
  if (state.pane === 'mixer' || (!state.showOutputs && source?.kind !== 'instrument' && source?.kind !== 'audio'))
    setSession({ pointSelection: undefined });
});
export function chooseTrackView(id: string, mode: TrackView) {
  setLaneTools(id, { mode });
  setSession({ track: id, pointSelection: undefined });
  adjust({ regionTool: false });
}
export function needsLive(id: string, key: string) {
  if (!/^(synth|sampler|midi)\./.test(key)) return false;
  const { project, library } = session();
  const t = project.tracks.find((t) => t.id === id);
  return !!t?.instrument && !!editedSource(t, library);
}
// A direct lane shortcut (including from a mixer strip) should never
// focus a hidden row. Expanding leaves the summing route untouched.
export function expandTrack(id: string) {
  const folder = parentOf(session().project, id);
  if (folder?.collapsed) commit('Expand ' + folder.name, (p) => editFolder(p, folder.id, { collapsed: false }));
}
export function automate(id: string, parameter = 'gain') {
  // Dedicated lane shortcuts and the contextual action must both let the
  // user decide before switching away from an edited instrument return.
  if (needsLive(id, parameter)) {
    adjust({ sourceLane: { id, key: parameter } });
    return;
  }
  expandTrack(id);
  setSession((s) => ({
    track: id,
    selected: [],
    region: undefined,
    pointSelection: undefined,
    laneTools: { ...s.laneTools, [id]: { ...s.laneTools[id], mode: 'automation', automationTool: 'point' } },
    automation: { ...s.automation, [id]: parameter },
  }));
  adjust({
    inspector: undefined,
    device: undefined,
    showOutputs: true,
    reveal: id,
    pane: desk().pane === 'mixer' ? 'both' : desk().pane,
    regionTool: false,
  });
}
export function showPiano(id: string, phrase?: ReturnType<typeof noteBounds>) {
  setSession({ track: id, selected: [] });
  const height = document.querySelector('.desk-panels')?.clientHeight ?? Infinity;
  // A phrase needs room for the note rows as well as the two toolbars.
  // Expand the roll first. On very short screens keep Keys one tap away.
  const rollHeight = phrase ? 120 + (phrase.high - phrase.low + 2) * 12 : 0;
  const keys = height >= Math.max(285, rollHeight + 115);
  const available = height - Math.max(260, Math.round(height * desk().ratio));
  const small = phrase ? available < rollHeight + (keys ? 115 : 0) : height < 345;
  adjust({
    bottom: 'piano',
    pane: small || desk().pane === 'mixer' ? 'mixer' : 'both',
    revealPhrase: phrase ? { track: id, ...phrase } : undefined,
    ...(phrase ? { keys } : {}),
  });
}
// Recording from the rack should leave the controls under the player's fingers.
export function showRecordingKeys(id: string) {
  if (desk().pane === 'timeline' || !document.querySelector('.desk-lower')) showPiano(id);
  adjust({ keys: true });
}
export function editDevicePanel(id: string, unit: Unit | 'instrument' = 'instrument') {
  adjust({ device: { id, unit }, inspector: undefined });
}
export function inspect(id: string, section: InspectorSection = 'Channel', insert?: InsertId) {
  setSession({ track: id });
  adjust({ inspector: { id, section, insert }, device: undefined });
}
export function focusClip(clip: Clip, detail = false) {
  setSession({ track: clip.track, selected: [clip.id] });
  if (detail) adjust({ detail: clip.id });
}
export function insertSource(source: number) {
  const s = session();
  const lane = s.project.tracks.find((t) => t.id === s.track && t.kind === 'audio') ?? insertTrack('audio');
  if (!lane) return;
  placeClip(newClip(lane.id, source, snapped(transport().seconds, s.project)));
}
// Frame a single passage independently of the playhead's previous screen
// position. Keep a small lead-in and leave the rest of the viewport for
// the actual content, even when jumping from the end of another passage.
export function framePassage(start: number, seconds: number) {
  adjust({
    pane: 'timeline',
    zoom: clamp((session().duration * 0.82) / Math.max(0.001, seconds), 1, 65536),
    frameTime: start,
  });
}
export function zoom(next: number) {
  adjust({ zoom: clamp(next, 1, 65536), offset: next === 1 ? 0 : desk().offset });
}
export function marker() {
  const time = transport().seconds;
  const project = session().project;
  const found = project.markers.find((m) => Math.abs(m.time - time) < 0.001);
  const id = found?.id ?? crypto.randomUUID();
  if (found) {
    adjust({ selectedMarker: id });
    return;
  }
  commit('Add marker', (p) => ({
    ...p,
    markers: [...p.markers, { id, time, name: 'Marker ' + (p.markers.length + 1) }].sort((a, b) => a.time - b.time),
  }));
}

export function selectedClips() {
  const { selected, project } = session();
  const ids = new Set(selected);
  return project.clips.filter((c) => ids.has(c.id));
}
export function selectClip(c: Clip, extend: boolean, keepGroup = false) {
  const { selected } = session();
  if (extend) {
    setSession({
      track: c.track,
      selected: selected.includes(c.id) ? selected.filter((id) => id !== c.id) : [c.id, ...selected],
    });
  } else if (keepGroup && selected.includes(c.id)) {
    setSession({ track: c.track, selected: [c.id, ...selected.filter((id) => id !== c.id)] });
  } else focusClip(c);
}
export function moveGroup(original: Clip[], anchor: Clip, time: number, lane?: string) {
  const list = displayedTracks(session().project)
    .filter((t) => t.kind === 'audio')
    .map((t) => t.id);
  const rows = original.map((c) => list.indexOf(c.track));
  const from = list.indexOf(anchor.track);
  const dy = lane ? clamp(list.indexOf(lane) - from, -Math.min(...rows), list.length - 1 - Math.max(...rows)) : 0;
  const dt = clamp(
    time - anchor.start,
    -Math.min(...original.map((c) => c.start)),
    maxTime - Math.max(...original.map((c) => c.start)),
  );
  const changes = new Map(original.map((c, i) => [c.id, { ...c, start: c.start + dt, track: list[rows[i] + dy] }]));
  commit(
    original.length > 1 ? 'Move clips' : 'Move clip',
    (p) => ({ ...p, clips: p.clips.map((c) => changes.get(c.id) ?? c) }),
    'timeline',
  );
  setSession({ track: changes.get(anchor.id).track });
}

type Action = 'split' | 'delete' | 'copy' | 'duplicate' | 'paste' | 'cut' | 'mute';
function regionAction(action: Action) {
  const s = session();
  const { region } = s;
  if (!region && action !== 'paste') return;
  try {
    const selection =
      action === 'paste'
        ? undefined
        : splitRegion(
            s.project,
            s.library,
            region,
            action === 'split' ? 'split' : action === 'delete' || action === 'cut' ? 'delete' : 'copy',
          );
    const copy = selection?.copy ?? s.clipboard;
    if (!copy || Array.isArray(copy) || (!copy.clips.length && !copy.notes.size)) return;
    if (action === 'copy' || action === 'cut') setSession({ clipboard: copy });
    if (action === 'copy') return;
    if (action === 'paste' || action === 'duplicate') {
      const at = action === 'paste' ? snapped(transport().seconds, s.project) : region.end;
      const result = pasteRegion(s.project, s.library, copy, at, action === 'paste' ? s.track : undefined);
      commit(action === 'paste' ? 'Paste region' : 'Duplicate region', () => result.project);
      setSession({ track: result.region.tracks[0], selected: result.selected });
      setSession({ region: result.region });
    } else if (selection) {
      commit(
        action === 'split' ? 'Split region' : action === 'cut' ? 'Cut region' : 'Delete region',
        () => selection.project,
      );
      setSession({ selected: selection.selected });
      setSession({ region: undefined });
      adjust({ regionTool: false });
    }
  } catch (e) {
    useAppStore.getState().setProcessingWarning((e as Error).message);
  }
}
export function clipAction(action: Action) {
  const s = session();
  if (action === 'paste' ? !Array.isArray(s.clipboard) : s.region && action !== 'mute') return regionAction(action);
  const items = action === 'paste' && Array.isArray(s.clipboard) ? s.clipboard : selectedClips();
  if (!items?.length) return;
  const ids = new Set(items.map((c) => c.id));
  const plural = items.length > 1 ? ' clips' : ' clip';
  if (action === 'copy' || action === 'cut') setSession({ clipboard: items });
  if (action === 'delete' || action === 'cut')
    commit('Remove' + plural, (p) => ({ ...p, clips: p.clips.filter((c) => !ids.has(c.id)) }));
  if (action === 'duplicate' || action === 'paste') {
    setSession({ region: undefined });
    const tracks = new Set(s.project.tracks.filter((t) => t.kind === 'audio').map((t) => t.id));
    const first = Math.min(...items.map((c) => c.start));
    const end = Math.max(...items.map((c) => c.start + clipLength(c, s.library)));
    const at = action === 'duplicate' ? end : snapped(transport().seconds, s.project);
    const copies = items.map((c) => ({
      ...c,
      id: crypto.randomUUID(),
      start: at + (c.start - first),
      track: action === 'paste' && items.length === 1 && tracks.has(s.track) ? s.track : c.track,
    }));
    if (copies.some((c) => !tracks.has(c.track) || !s.library.has(c.source) || c.start > maxTime)) {
      useAppStore.getState().setProcessingWarning('Choose an available audio lane and paste within the timeline.');
      return;
    }
    commit((action === 'duplicate' ? 'Duplicate' : 'Paste') + plural, (p) => ({
      ...p,
      clips: [...p.clips, ...copies],
    }));
    setSession({ track: copies[0].track, selected: copies.map((c) => c.id) });
  }
  if (action === 'split')
    commit('Split' + plural, (p) => {
      const at = transport().seconds;
      for (const c of items)
        if (at > c.start && at < c.start + clipLength(c, s.library)) p = splitClip(p, s.library, c.id, at);
      return p;
    });
  if (action === 'mute')
    commit('Mute' + plural, (p) => ({
      ...p,
      clips: p.clips.map((c) => (ids.has(c.id) ? { ...c, muted: !items[0].muted } : c)),
    }));
}

export function shortcuts(e: KeyboardEvent) {
  if (
    e.defaultPrevented ||
    document.querySelector('dialog[open]') ||
    useAppStore.getState().isProcessing ||
    (e.target instanceof Element && e.target.closest('input,textarea,select,[contenteditable],[role=slider]'))
  )
    return;
  const key = e.key.toLowerCase(),
    mod = e.ctrlKey || e.metaKey;
  const s = session();
  const c = s.project.clips.find((c) => c.id === s.selected[0]);
  const at = transport().seconds;
  if (!e.altKey && pointShortcut(key, mod, e.shiftKey)) {
    e.preventDefault();
    return;
  }
  if (mod && key === 'z') history(e.shiftKey ? 1 : -1);
  else if (mod && key === 'y') history(1);
  else if (mod && key === 'a') {
    setSession({ region: undefined });
    setSession({ selected: s.project.clips.map((c) => c.id) });
  } else if (mod && key === 'd') clipAction('duplicate');
  else if (mod && key === 's') popup('save');
  else if (mod && key === 'c') clipAction('copy');
  else if (mod && key === 'x') clipAction('cut');
  else if (mod && key === 'v') clipAction('paste');
  else if ((mod && key === 'e') || (!mod && key === 's')) clipAction('split');
  else if (mod || e.altKey) return;
  else if (key === 'delete' || key === 'backspace') clipAction('delete');
  else if (key === 'r') {
    const track = s.project.tracks.find((t) => t.id === s.track);
    if (!e.repeat) {
      if (track?.instrument) {
        if (!transport().midi) showRecordingKeys(track.id);
        toggleMidiTake(track);
      } else popup('record');
    }
  } else if (key === 'm') marker();
  else if (key === 'l') commit('Toggle loop', (p) => ({ ...p, loop: !p.loop }));
  else if (key === 'home') seek(0);
  else if (key === 'end') seek(s.duration);
  else if (key === 'escape') {
    setSession({ selected: [] });
    setSession({ region: undefined });
    adjust({ multiple: false, regionTool: false });
  } else if (key === 'enter' && c) focusClip(c, true);
  else if (key === '=' || key === '+') zoom(desk().zoom * 2);
  else if (key === '-') zoom(desk().zoom / 2);
  else if (key === 'arrowleft' || key === 'arrowright') {
    const sign = key === 'arrowleft' ? -1 : 1;
    const target =
      s.project.snap && !e.shiftKey
        ? afterBeats(pulse(s.project), at, (sign * 4) / s.project.snap)
        : at + sign * (e.shiftKey ? 1 : 0.01);
    seek(Math.max(0, target));
  } else return;
  e.preventDefault();
}

// Device dialogs live above the resizable panes. Rotation must not close
// one and interrupt a gesture. A removed owner or workspace change must.
useStudio.subscribe((s, prev) => {
  if (prev.view === 'console' && s.view !== 'console') adjust({ device: undefined, inspector: undefined });
});
useConsole.subscribe((s, prev) => {
  if (!s.dirty && s.project.markers !== prev.project.markers && hasScore(s.project) && !hasScore(prev.project)) {
    // The demo always opens at the full score, even if the empty desk
    // was zoomed in or displaying just the piano roll.
    // A 32-strip mixer can leave just one visible lane beneath the
    // tempo map. Start the long score with the arrangement in view,
    // keeping the pane switcher accessible on very short screens.
    const overview = studyTime(s.project, 0) != null && window.innerHeight >= 600;
    adjust({
      pane: overview ? 'timeline' : 'both',
      bottom: 'mixer',
      regionTool: false,
      grid: 'time',
      zoom: 1,
      offset: 0,
      frameTime: undefined,
      multiple: false,
    });
  }
  const request = desk().device;
  if (request && s.project.tracks !== prev.project.tracks) {
    const t = s.project.tracks.find((t) => t.id === request.id);
    if (!t?.instrument || (request.unit !== 'instrument' && !t.midiDevices?.[request.unit]))
      adjust({ device: undefined });
  }
  if (!s.library.size && prev.library.size) {
    adjust({
      offset: 0,
      zoom: 1,
      frameTime: undefined,
      multiple: false,
      inspector: undefined,
      detail: undefined,
      selectedMarker: undefined,
    });
    if (!recordingPhase(transport().phase)) seek(0);
  }
});
