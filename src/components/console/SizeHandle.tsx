import { useRef } from 'react';
import { clamp } from '../../lib/console/model';
import { drag } from './Controls';

type Props = {
  className: string;
  label: string;
  orientation: 'vertical' | 'horizontal';
  size: number;
  min: number;
  max: number;
  set: (size?: number) => void;
};

// Both separators grow the pane on their left or below them. Keep a tap
// distinct from the end of a drag so a second quick drag won't reset it.
export function SizeHandle({ className, label, orientation, size, min, max, set }: Props) {
  const tap = useRef<number>();
  const vertical = orientation === 'vertical';
  const smaller = vertical ? 'ArrowLeft' : 'ArrowDown';
  const larger = vertical ? 'ArrowRight' : 'ArrowUp';
  const resize = (value: number) => set(clamp(Math.round(value), min, max));
  return (
    <div
      className={className}
      role="separator"
      aria-orientation={orientation}
      aria-label={label}
      title={label + ' · Drag to adjust · Double-click to reset'}
      tabIndex={0}
      style={vertical ? { left: size } : undefined}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={size}
      aria-valuetext={size + ' pixels'}
      onDoubleClick={() => set()}
      onKeyDown={(e) => {
        if (![smaller, larger, 'Home', 'End', 'Enter'].includes(e.key)) return;
        e.preventDefault();
        e.stopPropagation();
        if (e.key === 'Enter') set();
        else if (e.key === 'Home') set(min);
        else if (e.key === 'End') set(max);
        else resize(size + (e.key === smaller ? -1 : 1) * (e.shiftKey ? 32 : 8));
      }}
      onPointerDown={(e) => {
        const start = vertical ? e.clientX : e.clientY;
        let moved = false;
        drag(
          e,
          (ev) => {
            const delta = vertical ? ev.clientX - start : start - ev.clientY;
            if (!moved && Math.abs(delta) < 3) return;
            moved = true;
            resize(size + delta);
          },
          (ev) => {
            if (moved || ev.type !== 'pointerup' || e.pointerType !== 'touch') {
              tap.current = undefined;
              return;
            }
            const now = performance.now();
            if (now - tap.current < 400) {
              tap.current = undefined;
              set();
            } else tap.current = now;
          },
        );
      }}
    />
  );
}
