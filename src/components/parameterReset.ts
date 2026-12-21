import type { MouseEvent, PointerEvent } from 'react';

type Tap = { x: number; y: number; time: number; pointer: number };
// Chromium can synthesize a double-click on a different control that
// appeared under the finger after the first tap closed a popup. Touch
// and pen already have a same-element recognizer below.
const contact = new WeakSet<Element>();
const touches = new WeakMap<Element, { start?: Tap; last?: Tap }>();

// Selecting an item separates two taps on the same picker trigger.
export function finishParameterTap(element: Element) {
  touches.delete(element);
}

// Native ranges and Safari don't consistently emit dblclick for touch.
// Observe in capture without taking pointer capture from the slider/knob.
// Key by rendered control so rerenders survive, but taps on two controls
// can never form a pair. A drag, scroll, pinch or long press cancels it.
export function parameterReset(reset: () => void, disabled = false) {
  const cancel = (e: PointerEvent) => { touches.delete(e.currentTarget); };
  return {
    'data-parameter': '',
    onDoubleClick(e: MouseEvent) {
      if (disabled || e.currentTarget.closest('fieldset:disabled')) return;
      e.preventDefault();
      if (!contact.has(e.currentTarget)) reset();
    },
    onPointerDownCapture(e: PointerEvent) {
      if (e.pointerType === 'mouse') contact.delete(e.currentTarget);
      else contact.add(e.currentTarget);
      if (disabled || !e.isPrimary || e.button !== 0 || e.pointerType === 'mouse' ||
          e.currentTarget.closest('fieldset:disabled')) return cancel(e);
      const start = { x: e.clientX, y: e.clientY, time: e.timeStamp, pointer: e.pointerId };
      touches.set(e.currentTarget, { start, last: touches.get(e.currentTarget)?.last });
    },
    onPointerMoveCapture(e: PointerEvent) {
      const start = touches.get(e.currentTarget)?.start;
      if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 8) cancel(e);
    },
    onPointerCancelCapture: cancel,
    onPointerUpCapture(e: PointerEvent) {
      const control = e.currentTarget;
      const pair = touches.get(control);
      if (!pair) return;
      const { start, last } = pair;
      cancel(e);
      if (!start || start.pointer !== e.pointerId || e.timeStamp - start.time > 350 ||
          Math.hypot(e.clientX - start.x, e.clientY - start.y) > 8) return;
      if (last && start.time - last.time < 400 && Math.hypot(last.x - start.x, last.y - start.y) <= 16) {
        // Let the second tap's native click/change complete first.
        setTimeout(() => { if (control.isConnected && !control.closest('fieldset:disabled')) reset(); }, 0);
      } else touches.set(control, { last: start });
    },
  };
}
