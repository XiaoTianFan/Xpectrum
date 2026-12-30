import type { PointerEvent as ReactPointer } from 'react';
import { fraction, parameterAt, type AutomationParameter } from '../../lib/console/automation';
import { editCurve } from '../../lib/console/curveEdit';
import { pointMotion, selectedSpan, type CurveSelection } from '../../lib/console/curveSelection';
import { clamp, snapped, type Point } from '../../lib/console/model';
import { splicePoints } from '../../lib/console/pointOps';
import { session, setSession } from '../../lib/console/session';
import { drag } from './Controls';
import { editBlocked, toTime, type Viewport } from './timelineGestures';
import { focusPoints, writePoints } from './automationEdit';

export function automationGesture(
  e: ReactPointer<HTMLElement>,
  id: string,
  p: AutomationParameter,
  points: Point[],
  handles: number[],
  view: Viewport,
  read: (pt?: Point) => void,
) {
  if (e.button || !e.isPrimary || editBlocked()) return;
  const { key } = p;
  const owner = view.scroller.current;
  const grip = e.currentTarget.hasAttribute('data-move-points');
  const rect = e.currentTarget.closest('.automation-lane').querySelector('.automation-plot').getBoundingClientRect();
  const height = Math.max(1, rect.height);
  // At overview zoom a pen or fingertip can cover multiple handles.
  // Select the nearest visible centre regardless of DOM/z order.
  let hit = -1;
  if (!grip) {
    let distance = (e.pointerType === 'touch' ? 14 : 10) ** 2;
    for (const i of handles) {
      const pt = points[i];
      const dx = rect.left + pt.time * view.scale - view.offset - e.clientX;
      if (dx * dx > distance) continue;
      const dy = rect.bottom - height * fraction(p, pt.value) - e.clientY;
      const d = dx * dx + dy * dy;
      if (d <= distance) {
        hit = i;
        distance = d;
      }
    }
  }
  const before = session();
  const mode = grip ? 'point' : e.altKey ? 'erase' : (before.laneTools[id]?.automationTool ?? 'point');
  const focus = before.pointSelection;
  const selected = focus?.track === id && focus.key === key ? focus : undefined;
  const range = (t: number, u = t): CurveSelection => ({ track: id, key, start: Math.min(t, u), end: Math.max(t, u) });
  const x = e.clientX,
    y = e.clientY;
  const scroll = owner.scrollLeft;
  const at = toTime(e, view);
  const pointer = (t: number, y: number, free: boolean): Point => ({
    time: Math.min(view.extent, snapped(t, before.project, free)),
    value: parameterAt(p, 1 - (y - rect.top) / height),
  });
  const dot = points[hit];
  if (e.altKey && dot) {
    e.stopPropagation();
    e.preventDefault();
    writePoints(id, key, splicePoints(points, hit, hit + 1, []));
    setSession({ pointSelection: undefined, selected: [], track: id, region: undefined });
    return;
  }
  const selecting = mode === 'point' || mode === 'select';
  const within = (t: number) => selected && t >= selected.start - 1e-9 && t <= selected.end + 1e-9;
  if (selecting && e.shiftKey && dot && selected) {
    e.stopPropagation();
    e.preventDefault();
    focusPoints(range(Math.min(selected.start, dot.time), Math.max(selected.end, dot.time)));
    return;
  }
  const selectedBody =
    selecting && selected && (grip || within(dot?.time ?? at)) && selectedSpan(points, selected).count > 0;
  const moving = selecting && ((mode === 'point' && dot) || selectedBody);
  const selectingRange = !moving && mode === 'select';
  const selection = selectedBody ? selected : dot ? range(dot.time) : range(at);
  const span = selectedSpan(points, selection);
  const lead = dot ? hit : span.first;
  const motion = moving ? pointMotion(points, selection, p, view.extent) : undefined;
  const start = pointer(at, y, e.shiftKey);
  const path: Point[] = [];
  let last = points;
  let published = points;
  let destination: CurveSelection | undefined;
  let moved = false;
  const put = (next: Point[]) => {
    if (next === last || next.length > 50000) return;
    last = next;
  };
  const publish = () => {
    if (last !== published) {
      // Capture the selection at its *old* times in the undo entry.
      // Moving it first can leave the restored points outside the band.
      writePoints(id, key, last, 'timeline');
      published = last;
    }
    if (destination && session().pointSelection !== destination) focusPoints(destination);
  };
  const draw = (q: Point) => {
    const base = mode === 'line' || mode === 'point' ? points : last;
    if (mode !== 'select') put(editCurve(base, path, mode, -1, start, q, 1 / view.scale));
    read(q);
  };
  if (moving) {
    focusPoints(selection);
    read(points[lead]);
  } else if (selectingRange) focusPoints(selection);
  else {
    setSession({ pointSelection: undefined, track: id, region: undefined, selected: [] });
    draw(start);
    publish();
  }

  const viewportLeft = owner.getBoundingClientRect().left + view.rail;
  const viewportRight = viewportLeft + (view.screen ?? view.visible);
  const canScroll = (!moving || !!dot) && !grip && (view.screen ?? view.visible) < view.extent * view.scale - 1;
  const apply = (ev: PointerEvent, delta: number) => {
    const dx = ev.clientX - x + delta;
    const t = clamp(at + dx / view.scale, 0, view.extent);
    const dy = y - ev.clientY;
    if (!moved && Math.hypot(dx, dy) < (e.pointerType === 'touch' ? 4 : 1)) return;
    moved = true;
    if (motion) {
      // A drag in the shaded area is value-only. A point also moves in
      // time. Keep a mostly axial gesture on its axis to avoid touch drift.
      const tx = dot && Math.abs(dx) > Math.abs(dy) * 0.16 && Math.abs(dx) > 2;
      const ty = !dot || Math.abs(dy) > Math.abs(dx) * 0.12;
      const anchor = points[lead].time;
      const dt = tx ? snapped(anchor + dx / view.scale, before.project, ev.shiftKey) - anchor : 0;
      const next = motion(dt, ty ? dy / height / (ev.shiftKey && grip ? 10 : 1) : 0);
      put(next.points);
      destination = next.range;
      read(next.points[lead]);
    } else if (selectingRange) focusPoints(range(dot?.time ?? at, t));
    else draw(pointer(t, ev.clientY, ev.shiftKey));
  };

  // UI events can arrive much faster than paint. Publish one audio revision
  // per frame, preserving the actual freehand path on high-rate pens.
  let frame = 0,
    pending: PointerEvent | undefined;
  let edge: PointerEvent | undefined;

  const samples: PointerEvent[] = [];
  const flush = () => {
    frame = 0;
    if (!owner.isConnected || editBlocked()) return;
    // Read geometry before writing any labels or curves and at most once
    // per frame, even with dozens of coalesced input samples.
    const delta = canScroll ? owner.scrollLeft - scroll : 0;
    if (samples.length) {
      for (const sample of samples) apply(sample, delta);
      samples.length = 0;
    }
    if (pending) apply(pending, delta);
    pending = undefined;
    publish();
    // Extend a range or stroke past the screen boundary without dropping
    // the pointer. A vertical move on the band never changes its time.
    if (edge) {
      const left = viewportLeft + 18 - edge.clientX,
        right = edge.clientX - viewportRight + 18;
      const dx = Math.max(0, right) - Math.max(0, left);
      const previous = owner.scrollLeft;
      if (dx) owner.scrollLeft += clamp(dx * 0.65, -16, 16);
      if (previous !== owner.scrollLeft) {
        pending = edge;
        frame = requestAnimationFrame(flush);
      }
    }
  };
  let lastX = x,
    lastY = y;
  drag(
    e,
    (ev) => {
      lastX = ev.clientX;
      lastY = ev.clientY;
      pending = undefined;
      edge =
        canScroll && Math.abs(lastX - x) > 8 && (lastX < viewportLeft + 18 || lastX > viewportRight - 18) ? ev : undefined;
      if (mode === 'pencil' || mode === 'erase') {
        const batch = ev.getCoalescedEvents?.();
        if (batch?.length) samples.push(...batch);
        else samples.push(ev);
      } else pending = ev;
      if (!frame) frame = requestAnimationFrame(flush);
    },
    (ev) => {
      cancelAnimationFrame(frame);
      edge = undefined;
      if (ev.type === 'pointerup') {
        if (lastX !== ev.clientX || lastY !== ev.clientY) pending = ev;
        flush();
        if (!moved && dot && selecting) focusPoints(range(dot.time));
        else if (!moved && selectedBody && !grip) setSession({ pointSelection: undefined });
        else if (selectingRange && !moved) setSession({ pointSelection: undefined });
      } else {
        const s = session();
        if (s.gesture === 'timeline' && s.before.at(-1)?.project === before.project)
          setSession({
            project: before.project,
            duration: before.duration,
            dirty: before.dirty,
            before: before.before,
            after: before.after,
            gesture: undefined,
          });
        if (session().project === before.project)
          setSession({
            pointSelection: before.pointSelection,
            automation: before.automation,
            track: before.track,
            selected: before.selected,
            region: before.region,
          });
      }
      read();
    },
    owner,
    true,
  );
}
