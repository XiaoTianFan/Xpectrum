import {
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type TouchEvent as ReactTouchEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { X } from 'lucide-react';
import { clamp } from '../../lib/console/model';
import { finishChange } from '../../lib/console/session';
import { wasHeld } from './laneGesture';
import { parameterReset } from '../parameterReset';

export function Dialog({
  title,
  icon,
  children,
  footer,
  close,
  className = '',
  locked = false,
  trackId,
}: {
  title: string;
  icon?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  close: () => void;
  className?: string;
  locked?: boolean;
  trackId?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const d = ref.current;
    d.showModal();
    return () => d.close();
  }, []);
  return (
    <dialog
      ref={ref}
      data-lane-track={trackId}
      className={'studio-dialog ' + className}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        if (!locked) close();
      }}
      onClick={(e) => {
        if (e.target === ref.current && !locked) close();
      }}
    >
      <section>
        <header>
          {icon}
          <h2>{title}</h2>
          {!locked && (
            <button aria-label="Close" onClick={close}>
              <X size={20} />
            </button>
          )}
        </header>
        <div className="studio-body">{children}</div>
        {footer && <footer>{footer}</footer>}
      </section>
    </dialog>
  );
}

export function Popover({
  title,
  anchor,
  children,
  close,
  className = '',
}: {
  title: string;
  anchor: DOMRect;
  children: ReactNode;
  close: () => void;
  className?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const d = ref.current;
    d.showModal();
    // The soft keyboard can both shrink and pan the visible area without
    // changing innerHeight. Keep point entry and its submit button reachable.
    const screen = window.visualViewport;
    const position = () => {
      const x = screen?.offsetLeft ?? 0,
        y = screen?.offsetTop ?? 0;
      const w = screen?.width || innerWidth,
        h = screen?.height || innerHeight;
      d.style.maxHeight = Math.max(1, Math.floor(h - 16)) + 'px';
      d.style.maxWidth = Math.max(1, Math.floor(w - 16)) + 'px';
      const width = d.offsetWidth,
        height = d.offsetHeight;
      const left = anchor.left + anchor.width / 2 > x + w / 2 ? anchor.right - width : anchor.left;
      d.style.left = clamp(left, x + 8, x + Math.max(8, w - width - 8)) + 'px';
      const top = anchor.bottom + height + 10 < y + h ? anchor.bottom + 5 : anchor.top - height - 5;
      d.style.top = clamp(top, y + 8, y + Math.max(8, h - height - 8)) + 'px';
    };
    position();
    // A multi-axis automation menu changes height when a different lane
    // is chosen. Keep the new actions in view, including in landscape.
    const observer = new ResizeObserver(position);
    observer.observe(d);
    window.addEventListener('resize', position);
    screen?.addEventListener('resize', position);
    screen?.addEventListener('scroll', position);
    return () => {
      screen?.removeEventListener('resize', position);
      screen?.removeEventListener('scroll', position);
      observer.disconnect();
      d.close();
      window.removeEventListener('resize', position);
    };
  }, [anchor]);
  return (
    <dialog
      ref={ref}
      className={'studio-menu ' + className}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onPointerDown={(e) => {
        if (e.target === ref.current) {
          e.preventDefault();
          close();
        }
      }}
    >
      <div
        onKeyDown={(e) => {
          if (!['ArrowDown', 'ArrowUp'].includes(e.key) || !(e.target instanceof HTMLButtonElement)) return;
          const list = [...(e.currentTarget as HTMLElement).querySelectorAll<HTMLButtonElement>('button:enabled')];
          e.preventDefault();
          list[(list.indexOf(e.target) + (e.key === 'ArrowDown' ? 1 : list.length - 1)) % list.length]?.focus();
        }}
      >
        {children}
      </div>
    </dialog>
  );
}

// A tap immediately after dragging can lose its compatibility click. Waiting
// until touchend also keeps a shrinking toolbar from delivering the click to
// the next control under the finger. Leave scroll and multi-touch gestures alone.
export function tapAfterDrag(e: ReactTouchEvent<HTMLButtonElement>) {
  if (e.touches.length !== 1) return;
  const button = e.currentTarget;
  const start = e.touches[0];
  const finish = (event: TouchEvent) => {
    button.removeEventListener('touchend', finish);
    button.removeEventListener('touchcancel', finish);
    const end = event.changedTouches[0];
    if (
      event.defaultPrevented ||
      event.type !== 'touchend' ||
      !event.cancelable ||
      event.touches.length ||
      end?.identifier !== start.identifier
    )
      return;
    if (Math.hypot(end.clientX - start.clientX, end.clientY - start.clientY) >= 7) return;
    event.preventDefault();
    button.click();
  };
  button.addEventListener('touchend', finish, { passive: false });
  button.addEventListener('touchcancel', finish);
}

// All continuous changes in a drag or key repeat share one undo entry.
export function drag(
  e: ReactPointerEvent<HTMLElement>,
  move: (event: PointerEvent) => void,
  finish?: (event: PointerEvent) => void,
  owner?: HTMLElement,
  reversible = false,
) {
  if (e.button !== 0 || !e.isPrimary) return;
  e.preventDefault();
  e.stopPropagation();
  const el = owner ?? e.currentTarget;
  el.setPointerCapture(e.pointerId);
  const adjust = (event: PointerEvent) => {
    if (event.pointerId === e.pointerId && !wasHeld(e.nativeEvent)) move(event);
  };
  const cancel = () => end(new PointerEvent('pointercancel', { pointerId: e.pointerId, pointerType: e.pointerType }));
  const escape = (key: KeyboardEvent) => {
    if (key.key !== 'Escape') return;
    key.stopPropagation();
    key.preventDefault();
    cancel();
  };
  const end = (event: PointerEvent) => {
    if (event.pointerId !== e.pointerId) return;
    if (reversible) {
      window.removeEventListener('blur', cancel);
      window.removeEventListener('keydown', escape, true);
    }
    el.removeEventListener('pointermove', adjust);
    el.removeEventListener('pointerup', end);
    el.removeEventListener('lostpointercapture', end);
    el.removeEventListener('pointercancel', end);
    if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
    finish?.(event);
    finishChange();
  };
  if (reversible) {
    window.addEventListener('blur', cancel);
    window.addEventListener('keydown', escape, true);
  }
  el.addEventListener('pointermove', adjust);
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
  el.addEventListener('lostpointercapture', end);
}

export function useSize<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [size, set] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const element = ref.current;
    const update = () =>
      set((old) =>
        old.width === element.clientWidth && old.height === element.clientHeight
          ? old
          : { width: element.clientWidth, height: element.clientHeight },
      );
    const observer = new ResizeObserver(update);
    observer.observe(element);
    update();
    return () => observer.disconnect();
  }, []);
  return [ref, size] as const;
}

type NumberControl = {
  key?: string;
  label: string;
  value: number;
  min: number;
  max: number;
  update: (value: number) => void;
  precision?: number;
  step?: number;
  neutral?: number;
  disabled?: boolean;
  unit?: string;
  lane?: string;
};

// Keep intermediate strings (a minus, a decimal point) out of the audio
// graph. Commit once on focus change. Escape leaves the last value intact.
export function NumericEntry({
  label,
  value,
  min,
  max,
  step = 1,
  precision = 2,
  update,
  neutral,
  disabled = false,
}: NumberControl) {
  const [draft, setDraft] = useState<string>();
  const shown = Number(value.toFixed(precision));
  function commit() {
    const parsed = Number(draft);
    if (draft?.trim() && Number.isFinite(parsed)) {
      const next = clamp(Number(parsed.toFixed(precision)), min, max);
      if (next !== shown) update(next);
    }
    setDraft(undefined);
    finishChange();
  }
  return (
    <input
      type="number"
      aria-label={label}
      value={draft ?? shown}
      min={min}
      max={max}
      step={step}
      disabled={disabled}
      {...parameterReset(
        () => {
          setDraft(undefined);
          update(clamp(neutral, min, max));
          finishChange();
        },
        disabled || neutral === undefined,
      )}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
        if (e.key === 'Escape' && draft !== undefined) {
          e.preventDefault();
          setDraft(undefined);
        }
      }}
    />
  );
}

export function NumberField(props: NumberControl) {
  return (
    <label className="studio-number">
      {props.label}
      <span>
        <NumericEntry {...props} />
        {props.unit}
      </span>
    </label>
  );
}

export function Slider({
  label,
  value,
  min,
  max,
  step = 1,
  update,
  unit = '',
  neutral = 0,
  lane,
  disabled = false,
}: NumberControl) {
  const precision = step >= 1 ? 0 : step >= 0.1 ? 1 : step >= 0.01 ? 2 : 6;
  return (
    <div className="studio-slider" data-lane-key={lane}>
      <span>
        {label}
        <span className="slider-value">
          <NumericEntry
            label={label + ' value'}
            value={value}
            min={min}
            max={max}
            step={step}
            precision={precision}
            update={update}
            neutral={neutral}
            disabled={disabled}
          />
          {unit}
        </span>
      </span>
      <input
        type="range"
        onPointerDown={(e) => {
          if (e.currentTarget.closest('[data-lane-key]')) touchRange(e, update);
        }}
        aria-label={label}
        value={value}
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        {...parameterReset(() => {
          update(clamp(neutral, min, max));
          finishChange();
        }, disabled)}
        onChange={(e) => update(e.target.valueAsNumber)}
        onPointerUp={finishChange}
        onPointerCancel={finishChange}
        onBlur={finishChange}
        onKeyUp={finishChange}
      />
    </div>
  );
}

// A native range can jump on touch-down. Defer that first write until
// the tap finishes, or the finger moves far enough to start a drag.
export function touchRange(e: ReactPointerEvent<HTMLInputElement>, set: (value: number) => void, vertical = false) {
  if (e.pointerType === 'mouse' || !e.isPrimary || e.button !== 0 || e.currentTarget.disabled) return;
  const input = e.currentTarget;
  const rect = input.getBoundingClientRect();
  const span = vertical ? rect.height : rect.width;
  const pad = Math.min(9, span / 4);
  const at = (event: PointerEvent) => (vertical ? rect.bottom - event.clientY : event.clientX - rect.left);
  const lo = +input.min,
    hi = +input.max,
    step = +input.step || 1;
  const original = input.valueAsNumber;
  const thumb = pad + ((span - pad * 2) * (original - lo)) / (hi - lo);
  const offset = at(e.nativeEvent) - thumb;
  const grab = Math.abs(offset) <= pad + 3;
  let moved = false;
  const move = (event: PointerEvent) => {
    if (wasHeld(e.nativeEvent)) return;
    const unit = (at(event) - pad - (grab ? offset : 0)) / Math.max(1, span - pad * 2);
    const value = clamp(Number((lo + step * Math.round((unit * (hi - lo)) / step)).toFixed(7)), lo, hi);
    if (value !== input.valueAsNumber) set(value);
    moved = true;
  };
  const blockNative = (ev: TouchEvent) => {
    if (ev.cancelable) ev.preventDefault();
  };
  input.addEventListener('touchstart', blockNative, { passive: false, once: true });
  drag(e, move, (event) => {
    input.removeEventListener('touchstart', blockNative);
    if (!moved && !grab && event.type === 'pointerup') move(event);
  });
}
