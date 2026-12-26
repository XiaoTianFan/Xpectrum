// One recognizer for the desk and its native top-layer dialogs. Parameter
// addresses are explicit so changing captions or languages can't retarget
// an edit. Resolve the owner at the beginning, never from current focus.
export type Target = {
  id: string;
  keys: string[];
  anchor: DOMRect;
  owner: HTMLElement;
};
const held = new WeakSet<Event>();
export const wasHeld = (start: Event) => held.has(start);

function control(target: EventTarget) {
  if (!(target instanceof Element)) return;
  const owner = target.closest<HTMLElement>('[data-lane-key]');
  const id = owner?.closest<HTMLElement>('[data-lane-track]')?.dataset.laneTrack;
  if (owner && id && owner.dataset.laneKey) return { owner, id };
}

export function laneGestures(open: (target: Target) => void) {
  const scope = new AbortController();
  const options = { capture: true, signal: scope.signal };
  let waiting: { pointer: PointerEvent; timer: number; owner: HTMLElement } | undefined;
  let guard = 0;
  let suppress = false;
  const cancel = () => {
    if (waiting) clearTimeout(waiting.timer);
    waiting = undefined;
  };
  function show(owner: HTMLElement, id: string, x?: number, y?: number) {
    if (!owner.isConnected || owner.closest('[data-lane-track]')?.getAttribute('data-lane-track') !== id) return;
    const keys = [owner.dataset.laneKey, ...(owner.dataset.otherKeys?.split(' ') ?? [])];
    const anchor = x === undefined ? owner.getBoundingClientRect() : new DOMRect(x, y, 0, 0);
    open({ id, keys, owner, anchor });
  }
  function hold(e: PointerEvent, owner: HTMLElement, id: string) {
    cancel();
    held.add(e);
    suppress = true;
    guard = performance.now() + 900;
    show(owner, id, e.clientX, e.clientY);
  }
  document.addEventListener(
    'pointerdown',
    (e) => {
      cancel();
      suppress = false;
      // Firefox doesn't fire contextmenu on a disabled select or switch.
      // The pointer event still reaches capture even on these native controls.
      if (e.button === 2 && e.target instanceof Element && e.target.closest(':disabled')) {
        const address = control(e.target);
        if (address) {
          e.preventDefault();
          show(address.owner, address.id, e.clientX, e.clientY);
        }
        return;
      }
      if (e.button !== 0 || !e.isPrimary || e.pointerType === 'mouse') return;
      const address = control(e.target);
      if (!address) return;
      const { owner, id } = address;
      waiting = { pointer: e, owner, timer: window.setTimeout(() => hold(e, owner, id), 540) };
    },
    options,
  );
  document.addEventListener(
    'pointermove',
    (e) => {
      if (!waiting || e.pointerId !== waiting.pointer.pointerId) return;
      const start = waiting.pointer;
      if (Math.hypot(e.clientX - start.clientX, e.clientY - start.clientY) > 6) cancel();
      else e.stopPropagation(); // finger jitter must not move a captured dial
    },
    options,
  );
  const end = (e: PointerEvent) => {
    if (e.pointerId === waiting?.pointer.pointerId) cancel();
    if (suppress) guard = performance.now() + 500;
  };
  document.addEventListener('pointerup', end, options);
  document.addEventListener('pointercancel', end, options);
  document.addEventListener('scroll', cancel, options);
  window.addEventListener('blur', cancel, { signal: scope.signal });
  document.addEventListener('visibilitychange', cancel, options);
  document.addEventListener(
    'touchend',
    (e) => {
      if (suppress && performance.now() <= guard && e.cancelable) e.preventDefault();
    },
    { ...options, passive: false },
  );
  document.addEventListener(
    'click',
    (e) => {
      if (!suppress || performance.now() > guard || !e.detail) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      suppress = false;
    },
    options,
  );
  document.addEventListener(
    'contextmenu',
    (e) => {
      if (document.querySelector('dialog.lane-menu[open]')) {
        e.preventDefault();
        return;
      }
      const address = control(e.target);
      if (!address) return;
      e.preventDefault();
      e.stopPropagation();
      if (suppress && performance.now() <= guard) return;
      const { owner, id } = address;
      if (waiting?.owner === owner) hold(waiting.pointer, owner, id);
      else show(owner, id, e.clientX || e.clientY ? e.clientX : undefined, e.clientY);
    },
    options,
  );
  document.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Escape') cancel();
      if (!(e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey))) return;
      const address = control(e.target);
      if (!address) return;
      e.preventDefault();
      e.stopPropagation();
      show(address.owner, address.id);
    },
    options,
  );
  return () => {
    cancel();
    scope.abort();
  };
}
