import { useEffect, useLayoutEffect, useState, type RefObject } from 'react';
import { create } from 'zustand';

// The header and viewport are siblings, and the viewport can unmount
// independently while the timeline or piano roll uses the available space.
type Jump = { show: boolean; toTop: boolean; jump?: () => void };
export const useMixerJump = create<Jump>(() => ({ show: false, toTop: false }));

// A diagonal gesture shouldn't move the channel being adjusted out from
// under the pointer on both axes. Lock once per touch or trackpad gesture.
// Leave native scrollbars, keyboard access and browser zoom intact.
export function useMixerScroll(ref: RefObject<HTMLDivElement>) {
  const [compact, setCompact] = useState(false);
  useEffect(() => {
    const el = ref.current;
    let frame = 0;
    let wheelAt = -Infinity;
    let wheelX = false;
    let pointer: number | undefined;
    let x = 0,
      y = 0,
      start = 0,
      last = 0,
      previous = 0,
      velocity = 0;
    let horizontal: boolean | undefined;
    let dragged = false;
    const canX = () => el.scrollWidth > el.clientWidth;
    const canY = () => el.scrollHeight > el.clientHeight;
    const cancel = () => {
      cancelAnimationFrame(frame);
      frame = 0;
    };
    const position = () => {
      const room = el.scrollHeight - el.clientHeight;
      const show = room > 20;
      const toTop = el.scrollTop > room * 0.5;
      const state = useMixerJump.getState();
      if (show !== state.show || toTop !== state.toTop) useMixerJump.setState({ show, toTop });
    };
    useMixerJump.setState({
      jump: () => {
        cancel();
        el.scrollTop = useMixerJump.getState().toTop ? 0 : el.scrollHeight;
      },
    });
    const size = new ResizeObserver(() => {
      // In short panes the mode row scrolls away before the faders
      // are in reach. Keep the mode with the pinned title there.
      setCompact(el.clientHeight < 380);
      position();
    });
    size.observe(el);
    const master = el.querySelector('.master-strip');
    if (master) size.observe(master);
    el.addEventListener('scroll', position, { passive: true });
    function wheel(e: WheelEvent) {
      cancel();
      if (e.ctrlKey || e.metaKey || e.defaultPrevented || (!canX() && !canY())) return;
      const dx = e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX;
      const dy = e.shiftKey && !e.deltaX ? 0 : e.deltaY;
      if (!dx && !dy) return;
      if (e.timeStamp - wheelAt > 130) wheelX = canX() && (!canY() || Math.abs(dx) > Math.abs(dy));
      wheelAt = e.timeStamp;
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? (wheelX ? el.clientWidth : el.clientHeight) : 1;
      if (wheelX) el.scrollLeft += (dx || (!canY() ? dy : 0)) * unit;
      else el.scrollTop += dy * unit;
    }
    function down(e: PointerEvent) {
      cancel();
      if (!e.isPrimary) {
        pointer = undefined;
        return;
      }
      dragged = false;
      if (e.pointerType === 'mouse' || e.button !== 0 || !(e.target instanceof Element)) return;
      if (e.target.closest('input, select, [role="slider"], [data-reorder]')) return;
      if (!canX() && !canY()) return;
      pointer = e.pointerId;
      x = e.clientX;
      y = e.clientY;
      previous = e.timeStamp;
      last = velocity = 0;
      horizontal = undefined;
    }
    function move(e: PointerEvent) {
      if (pointer !== e.pointerId) return;
      const dx = x - e.clientX,
        dy = y - e.clientY;
      if (horizontal === undefined) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) < 5) return;
        dragged = true;
        horizontal = canX() && (!canY() || Math.abs(dx) > Math.abs(dy));
        start = horizontal ? el.scrollLeft : el.scrollTop;
        el.setPointerCapture(e.pointerId);
      }
      const delta = horizontal ? dx : dy;
      if (horizontal) el.scrollLeft = start + delta;
      else el.scrollTop = start + delta;
      const dt = Math.max(4, e.timeStamp - previous);
      velocity = (dt < 80 ? 0.45 * velocity : 0) + (0.55 * (delta - last)) / dt;
      previous = e.timeStamp;
      last = delta;
    }
    function end(e: PointerEvent) {
      if (e.pointerId !== pointer) return;
      pointer = undefined;
      if (
        !dragged ||
        e.type !== 'pointerup' ||
        e.timeStamp - previous > 80 ||
        Math.abs(velocity) < 0.1 ||
        matchMedia('(prefers-reduced-motion: reduce)').matches
      )
        return;
      const axis = horizontal ? 'scrollLeft' : 'scrollTop';
      let t = performance.now();
      const tick = (now: number) => {
        const dt = Math.max(1, Math.min(now - t, 40));
        t = now;
        velocity *= Math.exp(-dt / 190);
        const old = el[axis];
        el[axis] += velocity * dt;
        if (old !== el[axis] && Math.abs(velocity) > 0.05) frame = requestAnimationFrame(tick);
      };
      frame = requestAnimationFrame(tick);
    }
    function click(e: MouseEvent) {
      if (dragged && e.detail) {
        e.preventDefault();
        e.stopPropagation();
      }
      dragged = false;
    }
    el.addEventListener('wheel', wheel, { passive: false });
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    el.addEventListener('click', click, true);
    return () => {
      cancel();
      el.removeEventListener('scroll', position);
      size.disconnect();
      useMixerJump.setState({ show: false, jump: undefined });
      el.removeEventListener('wheel', wheel);
      el.removeEventListener('pointerdown', down);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', end);
      el.removeEventListener('pointercancel', end);
      el.removeEventListener('click', click, true);
    };
  }, [ref]);
  return compact;
}

// Retain every title and drop target in the flex row. Mount costly EQ,
// automation readers, routing controls and faders only near the viewport.
// Read the CSS stride on resize, never force layout in a pointer handler.
export function useStripWindow(ref: RefObject<HTMLDivElement>, count: number) {
  const windowed = count > 16;
  const [range, setRange] = useState(() => ({ first: 0, end: Math.ceil(window.innerWidth / 120) + 3 }));
  useLayoutEffect(() => {
    if (!windowed) return;
    const rack = ref.current;
    const first = rack.querySelector<HTMLElement>('[data-strip-id]');
    let stride = 0,
      width = 0,
      previous = -1;
    const update = () => {
      if (!stride) return;
      const column = Math.floor(rack.scrollLeft / stride);
      if (previous === column) return;
      previous = column;
      const left = Math.max(0, column - 3),
        end = column + width + 4;
      setRange((old) => (old.first === left && old.end === end ? old : { first: left, end }));
    };
    const resize = () => {
      stride = first.getBoundingClientRect().width + parseFloat(getComputedStyle(rack).columnGap);
      if (!stride) return;
      width = Math.ceil(rack.clientWidth / stride);
      previous = -1;
      update();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(rack);
    observer.observe(first);
    resize();
    rack.addEventListener('scroll', update, { passive: true });
    return () => {
      observer.disconnect();
      rack.removeEventListener('scroll', update);
    };
  }, [ref, windowed, count]);
  return windowed ? range : { first: 0, end: count };
}
