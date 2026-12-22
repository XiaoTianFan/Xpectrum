import { useLayoutEffect, useRef, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { clamp } from '../../lib/console/model';
import { drag } from './Controls';

const cards = (lane: HTMLElement, selector = '.device-card') =>
  Array.from(lane.querySelectorAll<HTMLElement>(':scope > ' + selector));

function reveal(lane: HTMLElement, card: HTMLElement) {
  const rect = lane.getBoundingClientRect();
  const box = card.getBoundingClientRect();
  const left = box.left - rect.left - 8;
  const right = box.right - rect.left - lane.clientWidth + 8;
  if (left < 0 || right > 0) lane.scrollLeft += left < 0 || box.width > lane.clientWidth - 16 ? left : right;
}

// Native touch panning works across the cards. Limit custom scrolling to
// wheel input so vertical mouse wheels can traverse a single horizontal row.
export function useDeviceScroll() {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const lane = ref.current;
    let known = new Set(cards(lane));
    const observer = new MutationObserver(() => {
      const current = cards(lane);
      const added = current.find((card) => !known.has(card));
      known = new Set(current);
      if (added) {
        lane.scrollTop = 0;
        reveal(lane, added);
      }
    });
    observer.observe(lane, { childList: true });
    function wheel(event: WheelEvent) {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey) return;
      const x = event.deltaX,
        y = event.deltaY;
      const horizontal = event.shiftKey || Math.abs(x) > Math.abs(y);
      if (!horizontal) {
        if (lane.scrollHeight > lane.clientHeight) return;
        // Leave vertical scrollable controls (such as the send list) alone.
        let el = event.target instanceof Element ? event.target : null;
        while (el && el !== lane) {
          if (el.scrollHeight > el.clientHeight && /^(scroll|auto)$/.test(getComputedStyle(el).overflowY)) return;
          el = el.parentElement;
        }
      }
      if (lane.scrollWidth <= lane.clientWidth) return;
      event.preventDefault();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? lane.clientWidth : 1;
      lane.scrollLeft += (horizontal ? x || y : y) * unit;
    }
    lane.addEventListener('wheel', wheel, { passive: false });
    return () => {
      lane.removeEventListener('wheel', wheel);
      observer.disconnect();
    };
  }, []);
  return ref;
}

export function navigateDevices(event: KeyboardEvent<HTMLDivElement>) {
  if (event.target !== event.currentTarget || event.metaKey || event.ctrlKey || event.altKey) return;
  const lane = event.currentTarget;
  if (event.key === 'Home' || event.key === 'End') {
    event.preventDefault();
    lane.scrollLeft = event.key === 'Home' ? 0 : lane.scrollWidth;
  } else if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
    event.preventDefault();
    const start = lane.getBoundingClientRect().left + 8;
    const offsets = cards(lane).map((card) => card.getBoundingClientRect().left - start);
    lane.scrollLeft +=
      event.key === 'ArrowRight'
        ? (offsets.find((x) => x > 1) ?? lane.scrollWidth)
        : (offsets.reverse().find((x) => x < -1) ?? -lane.scrollWidth);
  }
}

export function moveDeviceKey(
  event: KeyboardEvent<HTMLButtonElement>,
  index: number,
  count: number,
  commit: (to: number) => void,
) {
  const to = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: count - 1 }[event.key];
  if (typeof to !== 'number') return;
  event.preventDefault();
  if (to < 0 || to >= count || to === index) return;
  commit(to);
}

// React can detach a focused element when inserting it at a new index.
// Restore keyboard focus and reveal the whole device after the DOM move.
export function focusMovedDevice(target: HTMLButtonElement) {
  requestAnimationFrame(() => {
    if (!target.isConnected) return;
    target.focus({ preventScroll: true });
    reveal(target.closest('.device-lane'), target.closest('.device-card'));
  });
}

// Only audio effects are reorderable. Fixed MIDI/source and output cards
// stay in place. Move the existing cards with transforms, then commit the
// new order exactly once and let the audio engine rebuild the path.
export function dragDevice(event: ReactPointerEvent<HTMLButtonElement>, index: number, commit: (to: number) => void) {
  if (!event.isPrimary || event.button !== 0) return;
  const grip = event.currentTarget;
  const lane = grip.closest<HTMLElement>('.device-lane');
  const items = cards(lane, '.chain-insert');
  const held = items[index];
  grip.focus({ preventScroll: true });
  const viewport = lane.getBoundingClientRect();
  const origins = items.map((el) => el.getBoundingClientRect().left);
  const from = origins[index];
  const offset = event.clientX - from;
  const start = lane.scrollLeft;
  const width = held.offsetWidth + parseFloat(getComputedStyle(lane).columnGap);
  let cursor = event.clientX,
    to = index,
    frame = 0,
    last = performance.now();
  let active = false;
  function paint() {
    const x = clamp(cursor - offset + lane.scrollLeft - start, origins[0], origins.at(-1));
    held.style.transform = 'translateX(' + (x - from) + 'px)';
    const next = clamp(Math.round((x - origins[0]) / width), 0, items.length - 1);
    if (next !== to) {
      to = next;
      items.forEach((el, i) => {
        if (i === index) return;
        const delta = i > index && i <= to ? -width : i < index && i >= to ? width : 0;
        el.style.transform = delta ? 'translateX(' + delta + 'px)' : '';
      });
    }
  }
  function scroll(now: number) {
    frame = 0;
    if (!lane.isConnected) return;
    const edge = 48;
    const speed =
      clamp((cursor - viewport.right + edge) / edge, 0, 1) - clamp((viewport.left + edge - cursor) / edge, 0, 1);
    if (!speed || (speed < 0 && !to) || (speed > 0 && to === items.length - 1)) return;
    const old = lane.scrollLeft;
    lane.scrollLeft += Math.sign(speed) * Math.max(1, Math.abs(speed) * Math.min(now - last, 32) * 0.85);
    last = now;
    if (lane.scrollLeft !== old) {
      paint();
      frame = requestAnimationFrame(scroll);
    }
  }
  drag(
    event,
    (e) => {
      if (!active) {
        if (Math.abs(e.clientX - cursor) < 4) return;
        active = true;
        held.dataset.grabbed = 'true';
        lane.dataset.arrange = 'true';
      }
      cursor = e.clientX;
      paint();
      if (!frame) {
        last = performance.now();
        frame = requestAnimationFrame(scroll);
      }
    },
    (e) => {
      cancelAnimationFrame(frame);
      delete held.dataset.grabbed;
      delete lane.dataset.arrange;
      for (const card of items) card.style.removeProperty('transform');
      if (e.type === 'pointerup' && active && index !== to) commit(to);
      else if (e.type === 'pointerup' && !active && Math.abs(e.clientY - event.clientY) < 8) grip.click();
      else if (active)
        requestAnimationFrame(() => {
          if (held.isConnected) reveal(lane, held);
        });
    },
    lane,
    true,
  );
}
