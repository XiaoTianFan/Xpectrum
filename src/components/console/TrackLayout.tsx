import { useRef, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { clamp } from '../../lib/console/model';
import { commit, session } from '../../lib/console/session';
import { contents } from '../../lib/console/folderOrder';
import { maxRowHeight, moveLane, resizeLane, type LaneKey } from '../../lib/console/trackLayout';
import { drag } from './Controls';
import { adjust, useDesk } from './desk';
import { editBlocked } from './timelineGestures';

type SizeProps = { id: LaneKey; name: string; size: number; min: number; base: number };
export function RowEdge({ id, name, size, min, base }: SizeProps) {
  const tap = useRef<number>();
  const changing = useDesk((s) => s.rowResize?.id === id);
  const max = Math.max(maxRowHeight, min);
  function set(pixels?: number) {
    commit('Resize ' + name, (p) =>
      resizeLane(p, id, pixels == null ? undefined : clamp(Math.round(pixels), min, max) / base),
    );
  }
  return (
    <div
      role="separator"
      tabIndex={0}
      className="row-edge"
      data-changing={changing}
      title="Drag to resize · Double-click to use global height"
      aria-label={'Resize track · ' + name}
      aria-orientation="horizontal"
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={size}
      aria-valuetext={size + ' pixels'}
      onKeyDown={(e) => {
        if (!['Home', 'End', 'ArrowUp', 'ArrowDown', 'Enter'].includes(e.key)) return;
        e.stopPropagation();
        e.preventDefault();
        if (e.key === 'Enter') set();
        else
          set(
            e.key === 'Home'
              ? min
              : e.key === 'End'
                ? max
                : size + (e.key === 'ArrowUp' ? -1 : 1) * (e.shiftKey ? 32 : 8),
          );
      }}
      onDoubleClick={(e) => {
        e.stopPropagation();
        set();
      }}
      onPointerDown={(e) => {
        const origin = e.clientY;
        let moved = false;
        let latest = size;
        let frame = 0;
        const draw = () => {
          frame = 0;
          adjust({ rowResize: { id, height: latest } });
        };
        drag(
          e,
          (ev) => {
            const dy = ev.clientY - origin;
            if (!moved && Math.abs(dy) < 3) return;
            moved = true;
            latest = clamp(Math.round(size + dy), min, max);
            if (!frame) frame = requestAnimationFrame(draw);
          },
          (ev) => {
            cancelAnimationFrame(frame);
            if (moved) adjust({ rowResize: undefined });
            if (ev.type !== 'pointerup') {
              tap.current = undefined;
              return;
            }
            if (moved || Math.abs(ev.clientY - origin) >= 3) {
              tap.current = undefined;
              latest = clamp(Math.round(size + ev.clientY - origin), min, max);
              if (latest !== size) set(latest);
            } else if (ev.pointerType === 'touch') {
              const t = performance.now();
              if (t - tap.current < 390) {
                tap.current = undefined;
                set();
              } else tap.current = t;
            }
          },
          undefined,
          true,
        );
      }}
    />
  );
}

type Surface = 'tracks' | 'mixer' | 'video';
const idOf = (node: HTMLElement): LaneKey =>
  node.dataset.trackId ?? node.dataset.folderId ?? node.dataset.stripId ?? Number(node.dataset.videoLane);
const horizontal = (s: Surface) => s === 'mixer';
function lanes(owner: Element, surface: Surface) {
  const root = owner.closest<HTMLElement>(horizontal(surface) ? '.mixer-scroll' : '.arrange-scroll');
  const rows = Array.from(
    root.querySelectorAll<HTMLElement>(
      horizontal(surface) ? '[data-strip-id]' : '[data-video-lane],[data-track-id],[data-folder-id]',
    ),
  );
  return { root, rows };
}
export function orderKey(e: KeyboardEvent, id: LaneKey, surface: Surface) {
  if (!e.altKey || editBlocked()) return;
  const axis = horizontal(surface) ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown'];
  const direction = axis.indexOf(e.key);
  if (direction < 0) return;
  e.preventDefault();
  e.stopPropagation();
  const { rows } = lanes(e.currentTarget, surface);
  const start = rows.findIndex((el) => idOf(el) === id);
  const group = session().project.folders?.find((f) => f.id === id);
  const skip = direction && group && !group.collapsed ? contents(group).length : 0;
  const dest = rows[start + (direction ? 1 + skip : -1)];
  if (!dest) return;
  const row = rows[start];
  commit('Reorder tracks', (p) => moveLane(p, id, idOf(dest), !!direction));
  requestAnimationFrame(() => row.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
}

// Defer capture until movement so a simple tap still opens the track.
// Keep drag feedback out of the project and commit only once on release.
export function orderPointer(e: ReactPointerEvent, id: LaneKey, name: string, surface: Surface) {
  if (e.button !== 0 || !e.isPrimary || editBlocked()) return;
  const target = e.target as Element;
  if (
    surface === 'tracks' &&
    target.closest('.lane-controls,.lane-parameter,.lane-timing,.row-edge,.desk-action,dialog')
  )
    return;
  const { root, rows } = lanes(e.currentTarget, surface);
  if (rows.length < 2) return;
  const horizontal = surface === 'mixer';
  const source = rows.find((row) => idOf(row) === id);
  if (!source) return;
  const start = horizontal ? e.clientX : e.clientY;
  const pointer = e.pointerId;
  let indicator: HTMLDivElement | undefined, ghost: HTMLDivElement;
  let x = e.clientX,
    y = e.clientY;
  let frame = 0;
  let over: HTMLElement, after: boolean;
  const measure = () => {
    frame = 0;
    if (!root.isConnected) {
      done();
      return;
    }
    const box = root.getBoundingClientRect();
    const lo = horizontal ? box.left : box.top + root.querySelector<HTMLElement>('.ruler-row').offsetHeight;
    const hi = horizontal ? box.right : box.bottom;
    const coord = horizontal ? x : y;
    const first = rows[0].getBoundingClientRect();
    const last = rows[rows.length - 1].getBoundingClientRect();
    const low = Math.max(lo, horizontal ? first.left : first.top);
    const high = Math.min(hi, horizontal ? last.right : last.bottom);
    const bounds = (row: HTMLElement) => row.getBoundingClientRect();
    let a = 0,
      b = rows.length;
    while (a < b) {
      const m = (a + b) >>> 1,
        r = bounds(rows[m]);
      if (coord < (horizontal ? r.left + r.width * 0.5 : r.top + r.height * 0.5)) b = m;
      else a = m + 1;
    }
    over = rows[Math.min(a, rows.length - 1)];
    after = a === rows.length;
    const r = bounds(over);
    const edge = horizontal ? (after ? r.right : r.left) : after ? r.bottom : r.top;
    indicator.style.cssText = horizontal
      ? 'top:' +
        box.top +
        'px;height:' +
        root.clientHeight +
        'px;left:' +
        clamp(edge - 1.5, low, high - 3) +
        'px;width:3px'
      : 'left:' +
        box.left +
        'px;width:' +
        root.clientWidth +
        'px;top:' +
        clamp(edge - 1.5, low, high - 3) +
        'px;height:3px';
    ghost.style.transform =
      'translate(' +
      clamp(x + 12, 5, window.innerWidth - 182) +
      'px,' +
      clamp(y - 41, 5, window.innerHeight - 37) +
      'px)';
    const dy =
      coord < lo + 26
        ? -Math.min(21, (lo + 26 - coord) * 0.6)
        : coord > hi - 26
          ? Math.min(21, (coord - hi + 26) * 0.6)
          : 0;
    if (Math.abs(dy) > 0.5) {
      const pos = horizontal ? 'scrollLeft' : 'scrollTop';
      const prior = root[pos];
      root[pos] += dy;
      if (prior !== root[pos]) frame = requestAnimationFrame(measure);
    }
  };
  const move = (ev: PointerEvent) => {
    if (ev.pointerId !== pointer) return;
    x = ev.clientX;
    y = ev.clientY;
    if (!indicator) {
      if (Math.abs((horizontal ? x : y) - start) < (e.pointerType === 'touch' ? 7 : 4)) return;
      if (!root.isConnected || editBlocked()) {
        done();
        return;
      }
      root.setPointerCapture(pointer);
      indicator = document.createElement('div');
      indicator.className = 'track-insertion';
      ghost = document.createElement('div');
      ghost.className = 'moving-track';
      ghost.textContent = name;
      ghost.style.borderLeftColor = getComputedStyle(source).getPropertyValue('--strip');
      document.body.append(indicator, ghost);
      root.classList.add('ordering');
      source.classList.add('being-moved');
    }
    ev.preventDefault();
    if (!frame) frame = requestAnimationFrame(measure);
  };
  const end = (ev: PointerEvent) => {
    if (ev.pointerId !== pointer) return;
    if (indicator && ev.type === 'pointerup' && root.isConnected && !editBlocked()) {
      x = ev.clientX;
      y = ev.clientY;
      cancelAnimationFrame(frame);
      measure();
      commit('Reorder tracks', (p) => moveLane(p, id, idOf(over), after));
    }
    done();
  };
  const lost = (ev: PointerEvent) => {
    if (ev.target === root && ev.pointerId === pointer) done();
  };
  const cancel = (ev: globalThis.KeyboardEvent) => {
    if (ev.key === 'Escape') {
      ev.preventDefault();
      done();
    }
  };
  function done() {
    cancelAnimationFrame(frame);
    window.removeEventListener('pointermove', move, true);
    window.removeEventListener('pointerup', end, true);
    window.removeEventListener('pointercancel', end, true);
    window.removeEventListener('blur', done);
    root.removeEventListener('lostpointercapture', lost);
    if (indicator && root.hasPointerCapture(pointer)) root.releasePointerCapture(pointer);
    window.removeEventListener('keydown', cancel, true);
    if (indicator) {
      root.classList.remove('ordering');
      source.classList.remove('being-moved');
      indicator.remove();
      ghost.remove();
    }
  }
  window.addEventListener('pointermove', move, { capture: true, passive: false });
  window.addEventListener('pointerup', end, true);
  window.addEventListener('pointercancel', end, true);
  window.addEventListener('keydown', cancel, true);
  root.addEventListener('lostpointercapture', lost);
  window.addEventListener('blur', done);
}
