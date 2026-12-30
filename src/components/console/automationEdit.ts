import { pulse, afterBeats } from '../../lib/console/tempo';
import { pendingLane } from '../../lib/console/automationRecorder';
import { activeParameter, automationParameters, withLane } from '../../lib/console/automation';
import { nudgePoints, removeSelection, selectedSpan, type CurveSelection } from '../../lib/console/curveSelection';
import { editedSource, stripFor, type Point } from '../../lib/console/model';
import { change, session, setLaneTools, setSession, trackView } from '../../lib/console/session';

export function focusPoints(range: CurveSelection) {
  const s = session(),
    id = range.track;
  setSession({
    pointSelection: range,
    track: id,
    region: undefined,
    selected: s.selected.length ? [] : s.selected,
    automation: s.automation[id] === range.key ? s.automation : { ...s.automation, [id]: range.key },
  });
}

// Region still edits clips across multiple lanes. A single automation lane
// targets only its active curve, including when the background is a clip.
export function regionToPoints() {
  const { region, project, library, laneTools, automation } = session();
  if (!region || region.tracks.length !== 1) return false;
  const t = project.tracks.find((t) => t.id === region.tracks[0]);
  if (!t || trackView(t, laneTools) !== 'automation') return false;
  const strip = stripFor(t, library);
  const { key } = activeParameter(automationParameters(t, strip), automation[t.id], strip.curves);
  const tool = laneTools[t.id]?.automationTool;
  if (tool && tool !== 'point' && tool !== 'select') setLaneTools(t.id, { automationTool: 'point' });
  focusPoints({ track: t.id, key, start: region.start, end: region.end });
  return true;
}

export function writePoints(id: string, key: string, points: Point[], gesture?: string, bypass = false) {
  const s = session(),
    t = s.project.tracks.find((t) => t.id === id);
  if (!t || pendingLane(s, id, key) || points.length > 50000) return;
  const current = stripFor(t, s.library);
  const strip = withLane(current, key, points, bypass);
  if (current === strip) return;
  change(
    id,
    editedSource(t, s.library) ? { edited: strip } : { mix: strip },
    (bypass ? 'Disable' : !points.length ? 'Clear' : 'Edit') + ' automation · ' + t.name,
    gesture,
  );
  if (s.pointSelection?.track === id && s.pointSelection.key === key && (bypass || !points.length))
    setSession({ pointSelection: undefined });
}

type Command = 'delete' | 'all' | 'arrowup' | 'arrowdown' | 'arrowleft' | 'arrowright';
export function pointAction(action: Command, big = false, step?: number) {
  const { pointSelection: range, project, library, laneTools } = session();
  if (!range) return;
  const { track: id, key } = range;
  const t = project.tracks.find((t) => t.id === id);
  if (!t || trackView(t, laneTools) !== 'automation') return;
  const strip = stripFor(t, library),
    points = strip.curves[key] ?? [];
  if (action === 'delete') {
    writePoints(id, key, removeSelection(points, range));
    setSession({ pointSelection: undefined });
    return;
  }
  if (action === 'all') {
    if (points.length) focusPoints({ ...range, start: points[0].time, end: points.at(-1).time });
    return;
  }
  const p = automationParameters(t, strip).find((p) => p.key === key);
  if (!p || !selectedSpan(points, range).count) return;
  const dx = +(action === 'arrowright') - +(action === 'arrowleft');
  const dy = +(action === 'arrowup') - +(action === 'arrowdown');
  const distance = dx * (big ? 10 : 1);
  const offset =
    step === undefined && project.snap
      ? afterBeats(pulse(project), range.start, (4 * distance) / project.snap) - range.start
      : (step ?? 0.01) * distance;
  const moved = nudgePoints(points, range, p, offset, dy * (big ? 10 : 1));
  if (moved.points === points) return;
  writePoints(id, key, moved.points);
  if (dx) focusPoints(moved.range);
}
export function pointShortcut(key: string, mod: boolean, shift: boolean) {
  if (!session().pointSelection) return false;
  if (key === 'escape') setSession({ pointSelection: undefined });
  else if (mod && key === 'a') pointAction('all');
  else if (mod) return false;
  else if (key === 'delete' || key === 'backspace') pointAction('delete');
  else if (key === 'arrowup' || key === 'arrowdown' || key === 'arrowleft' || key === 'arrowright')
    pointAction(key, shift);
  else return false;
  return true;
}
