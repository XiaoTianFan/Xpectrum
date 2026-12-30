import { useLayoutEffect, useRef, type RefObject } from 'react';
import { regionToPoints } from './automationEdit';
import { clamp, snapped, maxTime } from '../../lib/console/model';
import { session, setSession } from '../../lib/console/session';
import { recordingPhase, seek, transport } from '../../lib/console/transport';
import { useAppStore } from '../../store';
import { maxRowHeight } from '../../lib/console/trackLayout';
import { adjust, desk, useDesk, type Region } from './desk';

export type Viewport = {
  offset: number;
  visible: number;
  // For overscanned drawing windows, keep the physical width for controls.
  screen?: number;
  scale: number;
  rail: number;
  extent: number;
  scroller: RefObject<HTMLDivElement>;
};
// Playback follows its cursor except while the musician has their
// hand on the timeline. Otherwise a page turn can move a point, clip or
// selection underneath a stationary finger. No renders on clock ticks.
const manipulating = new WeakSet<HTMLElement>();
export const timelineHeld = (el: HTMLElement) => manipulating.has(el);
export const editBlocked = () => recordingPhase(transport().phase) || useAppStore.getState().isProcessing;
export const toTime = (event: { clientX: number }, view: Viewport) => {
  const el = view.scroller.current;
  return clamp(
    (event.clientX - el.getBoundingClientRect().left - view.rail + el.scrollLeft) / view.scale,
    0,
    view.extent,
  );
};
export { maxRowHeight };
const holdMs = 2000;
const slop = 6;
type Touch = { x: number; y: number; target: HTMLElement };
type Pinch = {
  a: number;
  b: number;
  dx: number;
  dy: number;
  zoom: number;
  height: number;
  time: number;
  row: RowAnchor;
  ruler: number;
};
type Selection = {
  id: number;
  x: number;
  y: number;
  time: number;
  index: number;
  rows: HTMLElement[];
  range?: Region;
  edge?: string;
};
type Pointer = {
  id: number;
  x: number;
  y: number;
  left: number;
  top: number;
  row?: HTMLElement;
  pan: boolean;
  moved: boolean;
  clip: boolean;
};
type RowAnchor = { node?: HTMLElement; ruler: number; part: number };
type ScrollAnchor = { time: number; x: number; row: RowAnchor; y: number };

// A lane can be taller than its neighbors because of overlaps or open
// tools. Keep the actual row and relative point under the zoom gesture.
function rowAt(el: HTMLElement, y: number, height: number): RowAnchor {
  const ruler = el.querySelector<HTMLElement>('.ruler-row').offsetHeight;
  const rows = el.getElementsByClassName('arrange-row');
  const pos = y + el.scrollTop + ruler;
  let lo = 0,
    hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const node = rows[mid] as HTMLElement;
    if (pos < node.offsetTop) hi = mid;
    else if (pos >= node.offsetTop + node.offsetHeight) lo = mid + 1;
    else return { node, ruler, part: (pos - node.offsetTop) / node.offsetHeight };
  }
  return { ruler, part: (pos - ruler) / height };
}
function scrollY({ node, ruler, part }: RowAnchor, height: number) {
  return node ? node.offsetTop - ruler + part * node.offsetHeight : part * height;
}

// Handle all multi-touch input before a clip, automation point or stretch
// pin can consume the second pointer. Keep changes out of the audio project
// until a real edit is made. Zoom and region selection are view state.
export function useTimelineGestures(view: Viewport, rowHeight: number, minimum: number, zoom: number) {
  const { scroller, scale, visible } = view;
  const frameTime = useDesk((s) => s.frameTime);
  const now = useRef({ view, rowHeight, minimum });
  const anchor = useRef<ScrollAnchor>(null);
  const prev = useRef({ zoom, scale: 0, visible });
  useLayoutEffect(() => {
    now.current = { view, rowHeight, minimum };
  });
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || visible <= 1) return;
    const offset = desk().offset;
    const focal = anchor.current;
    const prior = prev.current;
    if (frameTime != null) {
      el.scrollLeft = frameTime * scale - visible * 0.09;
      adjust({ frameTime: undefined });
    } else if (focal) {
      el.scrollLeft = focal.time * scale - focal.x;
      el.scrollTop = scrollY(focal.row, rowHeight) - focal.y;
      anchor.current = null;
    } else if (!prior.scale || prior.zoom !== zoom) {
      const cursor = transport().seconds;
      const relative = cursor * prior.scale - offset;
      const x = relative >= 0 && relative <= visible ? relative : visible * 0.5;
      el.scrollLeft = zoom === 1 ? 0 : !prior.scale ? offset : cursor * scale - x;
    } else if (prior.visible !== visible && offset) {
      // Keep the same leftmost time when the track header or viewport changes width.
      el.scrollLeft = (offset * scale) / prior.scale;
    }
    if (el.scrollLeft !== offset) adjust({ offset: el.scrollLeft });
    prev.current = { zoom, scale, visible };
  }, [scroller, visible, rowHeight, zoom, scale, frameTime]);

  useLayoutEffect(() => {
    const el = scroller.current;
    const touches = new Map<number, Touch>();
    let pinch: Pinch | undefined, pointer: Pointer | undefined, selection: Selection | undefined;
    let hold: number | undefined,
      autoScroll = 0,
      ignoring = false,
      suppress = false;
    let before: ReturnType<typeof session> | undefined;
    const cancelHold = () => {
      clearTimeout(hold);
      hold = undefined;
    };
    const stopScroll = () => {
      cancelAnimationFrame(autoScroll);
      autoScroll = 0;
    };
    const cancelChild = (id: number) => {
      const t = touches.get(id);
      if (!t) return;
      // A child may have captured the gesture at the scroller or a handle.
      let owner: HTMLElement = t.target;
      while (owner && owner !== el && !owner.hasPointerCapture(id)) owner = owner.parentElement;
      ignoring = true;
      (owner ?? el).dispatchEvent(
        new PointerEvent('pointercancel', { pointerId: id, pointerType: 'touch', bubbles: true }),
      );
      ignoring = false;
      if (el.isConnected) el.setPointerCapture(id);
    };
    const prevent = (e: Event) => {
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    function focalZoom(z: number, h: number, focus: ScrollAnchor) {
      const { view, rowHeight, minimum } = now.current;
      const height = clamp(Math.round(h), minimum, maxRowHeight);
      const value = clamp(z, 1, Math.min(65536, 6000000 / view.visible));
      if (value === desk().zoom && height === rowHeight) {
        anchor.current = null;
        el.scrollLeft = focus.time * view.scale - focus.x;
        el.scrollTop = scrollY(focus.row, rowHeight) - focus.y;
        return;
      }
      anchor.current = focus;
      adjust({ zoom: value, ...(height !== rowHeight && { rowHeight: height }) });
    }
    const wheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey || e.shiftKey) || (e.target instanceof Element && e.target.closest('dialog')))
        return;
      const { view, rowHeight } = now.current;
      const area = el.getBoundingClientRect();
      const x = clamp(e.clientX - area.left - view.rail, 0, view.visible);
      const y = Math.max(0, e.clientY - area.top - el.querySelector<HTMLElement>('.ruler-row').offsetHeight);
      const delta = (e.deltaY || e.deltaX) * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? el.clientHeight : 1);
      const growth = Math.exp(clamp(-delta * 0.0028, -1, 1));
      prevent(e);
      const vertical = e.shiftKey;
      focalZoom(desk().zoom * (vertical ? 1 : growth), rowHeight * (vertical ? growth : 1), {
        time: (x + el.scrollLeft) / view.scale,
        x,
        row: rowAt(el, y, rowHeight),
        y,
      });
    };
    const startPinch = () => {
      cancelHold();
      stopScroll();
      const entries = Array.from(touches);
      const [[a, t], [b, u]] = entries;
      const { view, rowHeight } = now.current;
      const rect = el.getBoundingClientRect();
      const ruler = el.querySelector<HTMLElement>('.ruler-row').offsetHeight;
      const x = (t.x + u.x) * 0.5 - rect.left - view.rail,
        y = (t.y + u.y) * 0.5 - rect.top - ruler;
      pinch = {
        a,
        b,
        dx: Math.abs(t.x - u.x),
        dy: Math.abs(t.y - u.y),
        time: (el.scrollLeft + x) / view.scale,
        row: rowAt(el, y, rowHeight),
        ruler,
        zoom: desk().zoom,
        height: rowHeight,
      };
      // Restore a short provisional drag if the second finger arrived a
      // fraction later than the first. Never undo unrelated project changes.
      const s = session();
      const rollback = before && s.gesture === 'timeline' && s.before.at(-1)?.project === before.project;
      pointer = undefined;
      selection = undefined;
      suppress = true;
      cancelChild(a);
      el.setPointerCapture(b);
      if (rollback)
        setSession({
          project: before.project,
          duration: before.duration,
          before: before.before,
          after: before.after,
          dirty: before.dirty,
          gesture: undefined,
        });
      if (before && before.library === s.library && before.project.tracks === session().project.tracks)
        setSession({
          track: before.track,
          selected: before.selected,
          region: before.region,
          pointSelection: before.pointSelection,
          automation: before.automation,
        });
    };
    const selectAt = (x: number, y: number, free: boolean) => {
      const s = selection;
      if (!s || !s.rows.length) return;
      const at = snapped(toTime({ clientX: x }, now.current.view), session().project, free);
      let low = 0,
        high = s.rows.length - 1;
      while (low < high) {
        const mid = (low + high) >>> 1;
        if (s.rows[mid].getBoundingClientRect().bottom <= y) low = mid + 1;
        else high = mid;
      }
      const end = low;
      const tracks = s.edge
        ? s.range.tracks
        : s.rows.slice(Math.min(s.index, end), Math.max(s.index, end) + 1).map((r) => r.dataset.trackId);
      const minWidth = Math.min(0.05, 2 / now.current.view.scale);
      // The opposite edge stays fixed, even when selecting right-to-left.
      let start = Math.min(s.time, at),
        stop = Math.max(s.time, at);
      if (stop - start < minWidth) {
        if ((at < s.time || s.edge === 'start' || s.time + minWidth > maxTime) && s.time >= minWidth) {
          start = s.time - minWidth;
          stop = s.time;
        } else {
          start = s.time;
          stop = Math.min(maxTime, s.time + minWidth);
        }
      }
      setSession({ region: { start, end: stop, tracks } });
      stopScroll();
      const box = el.getBoundingClientRect();
      const dx = x < box.left + now.current.view.rail + 8 ? -12 : x > box.right - 8 ? 12 : 0;
      const dy = y < box.top + 42 ? -6 : y > box.bottom - 8 ? 6 : 0;
      if (dx || dy)
        autoScroll = requestAnimationFrame(() => {
          if (!selection) return;
          const left = el.scrollLeft,
            top = el.scrollTop;
          el.scrollBy(dx, dy);
          if (left !== el.scrollLeft || top !== el.scrollTop) selectAt(x, y, free);
        });
    };
    const beginSelection = (p: Pointer, free: boolean, edge?: string) => {
      if (editBlocked() || !p.row) return;
      const rows = Array.from<HTMLElement>(el.querySelectorAll<HTMLElement>('[data-track-id]'));
      const index = rows.indexOf(p.row);
      if (index < 0) return;
      const range = session().region;
      const time =
        edge && range
          ? edge === 'start'
            ? range.end
            : range.start
          : snapped(toTime({ clientX: p.x }, now.current.view), session().project, free);
      selection = { id: p.id, x: p.x, y: p.y, time, index, rows, range, edge };
      setSession({ selected: [], track: p.row.dataset.trackId, pointSelection: undefined });
      suppress = true;
      el.setPointerCapture(p.id);
      if (!edge) selectAt(p.x, p.y, free);
    };
    const down = (e: PointerEvent) => {
      if (e.button !== 0 || !(e.target instanceof HTMLElement || e.target instanceof SVGElement)) return;
      const t = e.target;
      if (!pinch) suppress = false;
      if (t.closest('dialog,.rail-tools,.track-head,.video-head,.automation-colors,.point-actions')) return;
      const row = t.closest<HTMLElement>('.arrange-lane')?.closest<HTMLElement>('[data-track-id]');
      const touch = e.pointerType === 'touch';
      if (touch) {
        touches.set(e.pointerId, { x: e.clientX, y: e.clientY, target: t as HTMLElement });
        if (touches.size === 2) {
          prevent(e);
          startPinch();
          return;
        }
        if (touches.size > 2) {
          prevent(e);
          return;
        }
        before = session();
      }
      if (!row || editBlocked()) return;
      const edge = t.closest<HTMLElement>('[data-region-edge]')?.dataset.regionEdge;
      const clip = !!t.closest('.audio-clip,[data-midi-clip]');
      const arranging = row.dataset.view === 'arrange';
      const pan = touch && !clip && arranging && !t.closest('button,input,select,[role=button]');
      const p = {
        id: e.pointerId,
        x: e.clientX,
        y: e.clientY,
        left: el.scrollLeft,
        top: el.scrollTop,
        row,
        pan,
        moved: false,
        clip,
      };
      pointer = p;
      if (edge || desk().regionTool || (e.altKey && arranging)) {
        prevent(e);
        beginSelection(p, e.shiftKey, edge);
        return;
      }
      if (touch && arranging) {
        if (pan) {
          prevent(e);
          el.setPointerCapture(e.pointerId);
        }
        if (!t.closest('[data-trim]') && (pan || clip))
          hold = window.setTimeout(() => {
            if (pointer !== p || p.moved || touches.size !== 1 || editBlocked()) return;
            cancelChild(p.id);
            beginSelection(p, false);
          }, holdMs);
      }
    };
    const move = (e: PointerEvent) => {
      const t = touches.get(e.pointerId);
      if (t) {
        t.x = e.clientX;
        t.y = e.clientY;
      }
      if (pinch) {
        prevent(e);
        const t = touches.get(pinch.a),
          u = touches.get(pinch.b);
        if (!t || !u) return;
        const area = el.getBoundingClientRect();
        const x = (t.x + u.x) * 0.5 - area.left - now.current.view.rail;
        const y = (t.y + u.y) * 0.5 - area.top - pinch.ruler;
        const ratio = (a: number, b: number) => (a < 32 || Math.abs(a - b) < 3 ? 1 : Math.max(8, b) / a);
        const zx = ratio(pinch.dx, Math.abs(t.x - u.x));
        const zy = ratio(pinch.dy, Math.abs(t.y - u.y));
        focalZoom(pinch.zoom * zx, pinch.height * zy, { time: pinch.time, x, row: pinch.row, y });
        return;
      }
      if (selection?.id === e.pointerId) {
        prevent(e);
        selectAt(e.clientX, e.clientY, e.shiftKey);
        return;
      }
      const p = pointer;
      if (!p || p.id !== e.pointerId) return;
      const dx = p.x - e.clientX,
        dy = p.y - e.clientY;
      if (!p.moved && Math.hypot(dx, dy) > slop) {
        p.moved = true;
        cancelHold();
      }
      if (p.pan) {
        prevent(e);
        if (p.moved) {
          el.scrollLeft = p.left + dx;
          el.scrollTop = p.top + dy;
        }
      }
    };
    const end = (e: PointerEvent) => {
      if (ignoring) return;
      const p = pointer;
      touches.delete(e.pointerId);
      if (!touches.size) before = undefined;
      if (pinch) {
        prevent(e);
        if (!touches.size) pinch = undefined;
        return;
      }
      if (!p || p.id !== e.pointerId) return;
      pointer = undefined;
      cancelHold();
      stopScroll();
      if (selection) {
        prevent(e);
        if (e.type === 'pointercancel') setSession({ region: selection.range });
        else if (!selection.edge && regionToPoints()) adjust({ regionTool: false });
        selection = undefined;
      } else if (p.pan) {
        prevent(e);
        if (!p.moved && e.type === 'pointerup') {
          setSession({ region: undefined });
          setSession({ track: p.row.dataset.trackId, selected: [] });
          seek(snapped(toTime(e, now.current.view), session().project, e.shiftKey));
        }
      }
    };
    const context = (e: Event) => {
      if (touches.size || suppress) prevent(e);
    };
    const click = (e: MouseEvent) => {
      if (suppress && e.detail > 0) {
        prevent(e);
        suppress = false;
      }
    };
    const held = new Set<number>();
    const holdFollow = (e: PointerEvent) => {
      held.add(e.pointerId);
      manipulating.add(el);
    };
    const releaseFollow = (e: PointerEvent) => {
      if (held.delete(e.pointerId) && !held.size) manipulating.delete(el);
    };
    const clean = () => {
      held.clear();
      manipulating.delete(el);
      cancelHold();
      stopScroll();
      pointer = undefined;
      selection = undefined;
      pinch = undefined;
      before = undefined;
      touches.clear();
    };
    el.addEventListener('wheel', wheel, { passive: false, capture: true });
    el.addEventListener('pointerdown', holdFollow, true);
    window.addEventListener('pointerup', releaseFollow, true);
    window.addEventListener('pointercancel', releaseFollow, true);
    el.addEventListener('pointerdown', down, true);
    el.addEventListener('pointermove', move, true);
    el.addEventListener('pointerup', end, true);
    el.addEventListener('pointercancel', end, true);
    el.addEventListener('click', click, true);
    el.addEventListener('contextmenu', context, true);
    window.addEventListener('blur', clean);
    return () => {
      clean();
      el.removeEventListener('wheel', wheel, true);
      el.removeEventListener('pointerdown', holdFollow, true);
      window.removeEventListener('pointerup', releaseFollow, true);
      window.removeEventListener('pointercancel', releaseFollow, true);
      el.removeEventListener('pointerdown', down, true);
      el.removeEventListener('pointermove', move, true);
      el.removeEventListener('pointerup', end, true);
      el.removeEventListener('pointercancel', end, true);
      el.removeEventListener('click', click, true);
      el.removeEventListener('contextmenu', context, true);
      window.removeEventListener('blur', clean);
    };
  }, [scroller]);
}
