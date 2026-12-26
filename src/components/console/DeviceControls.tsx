import { canDrag } from './liveControls';
import { useEffect, useRef, type CSSProperties, type ReactNode } from 'react';
import { ArrowUpRight, Power, Spline } from 'lucide-react';
import { clamp } from '../../lib/console/model';
import { finishChange } from '../../lib/console/session';
import { parameterReset } from '../parameterReset';
import { drag, NumericEntry } from './Controls';
import './deviceControls.css';

export type DeviceCardProps = {
  key?: string;
  title: string;
  children: ReactNode;
  icon?: ReactNode;
  enabled?: boolean;
  toggle?: () => void;
  open?: () => void;
  actions?: ReactNode;
  width?: number;
  className?: string;
  enabledLabel?: string;
  description?: string;
  detailLabel?: string;
  style?: CSSProperties;
  deviceId?: string;
  powerLane?: string;
};

export function DeviceCard({
  title,
  children,
  icon,
  enabled,
  toggle,
  open,
  actions,
  width = 232,
  className = '',
  enabledLabel,
  description,
  detailLabel,
  style,
  deviceId,
  powerLane,
}: DeviceCardProps) {
  const label = (
    <>
      {icon}
      <span>{title}</span>
    </>
  );
  return (
    <section
      className={'device-card ' + className}
      data-device={deviceId}
      data-enabled={enabled}
      aria-label={title}
      style={{ '--device-width': width + 'px', ...style } as CSSProperties}
    >
      <div className="device-head">
        {(enabled !== undefined || toggle) && (
          <button
            type="button"
            className="device-enabled"
            data-lane-key={powerLane}
            aria-label={enabledLabel ?? 'Enable ' + title}
            aria-pressed={enabled !== false}
            title={toggle ? (enabled === false ? 'Enable ' : 'Bypass ') + title : title + ' · Automated'}
            disabled={!toggle}
            onClick={toggle}
          >
            <Power size={14} />
          </button>
        )}
        {open ? (
          <button
            type="button"
            className="device-title"
            aria-label={detailLabel ?? 'Open ' + title}
            title={description ?? 'Open ' + title}
            onClick={open}
          >
            {label}
            <ArrowUpRight size={14} />
          </button>
        ) : (
          <div className="device-title" title={description}>
            {label}
          </div>
        )}
        {actions}
      </div>
      <div className="device-body">{children}</div>
    </section>
  );
}

export function DeviceControls({ children, columns = 3 }: { children: ReactNode; columns?: number }) {
  return (
    <div className="device-controls" style={{ '--device-columns': columns } as CSSProperties}>
      {children}
    </div>
  );
}

export type DeviceKnobProps = {
  key?: string;
  label: string;
  name?: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  neutral?: number;
  log?: boolean;
  disabled?: boolean;
  update: (value: number) => void;
  lane?: string;
  automate?: () => void;
  automated?: boolean;
  // Additive automation keeps a usable base trim and a separate playhead tick.
  effective?: number;
  display?: string;
};

const sweep = 270;
const angle = (fraction: number) => sweep * (fraction - 0.5);
const point = (fraction: number) => {
  const r = (angle(fraction) * Math.PI) / 180;
  return (20 + 17 * Math.sin(r)).toFixed(2) + ' ' + (20 - 17 * Math.cos(r)).toFixed(2);
};
const arc = (a: number, b: number) =>
  'M' + point(a) + ' A17 17 0 ' + +(Math.abs(b - a) * sweep > 180) + ' ' + +(b > a) + ' ' + point(b);
const track = arc(0, 1);

// Positive logarithmic parameters start at their minimum. For controls
// with a true zero, log(1 + x) keeps the entire range accessible.
function knobScale(min: number, max: number, log: boolean) {
  const offset = min === 0 ? 1 : 0;
  const lo = min + offset,
    hi = max + offset;
  if (log && lo > 0 && hi > lo) {
    const span = Math.log(hi / lo);
    return {
      at: (x: number) => Math.log((clamp(x, min, max) + offset) / lo) / span,
      read: (f: number) => lo * Math.exp(f * span) - offset,
    };
  }
  return {
    at: (x: number) => (max <= min ? 0 : (clamp(x, min, max) - min) / (max - min)),
    read: (f: number) => min + (max - min) * f,
  };
}
function textValue(value: number, precision: number, unit: string) {
  const n = Number(value.toFixed(precision));
  if (unit === 'Hz' && n >= 1000) return Number((n / 1000).toFixed(2)) + ' kHz';
  if (unit === 'dB' && n <= -90) return '−∞ dB';
  return n + (unit && unit !== '%' && unit !== ':1' ? ' ' : '') + unit;
}

export function DeviceKnob({
  label,
  name = label,
  value,
  min,
  max,
  step = 1,
  unit = '',
  neutral = min,
  log = false,
  disabled = false,
  update,
  lane,
  automate,
  automated = false,
  effective,
  display,
}: DeviceKnobProps) {
  const ref = useRef<HTMLButtonElement>(null);
  const wheelEnd = useRef<number>(undefined);
  const wheel = useRef<(event: WheelEvent) => void>(undefined);
  const precision = step >= 1 ? 0 : Math.min(7, String(step).split('.')[1]?.length ?? 6);
  const scale = knobScale(min, max, log);
  const fraction = scale.at(value);
  const anchor = min < 0 && max > 0 ? scale.at(0) : 0;
  const locked = disabled || automated || max <= min;
  const shown = display ?? textValue(value, precision, unit);
  const readout = effective === undefined ? shown : shown + ' · Automated ' + textValue(effective, precision, unit);
  const quantize = (n: number) => clamp(Number((Math.round(n / step) * step).toFixed(precision)), min, max);
  const reset = () => {
    if (locked) return;
    update(clamp(neutral, min, max));
    finishChange();
  };
  // Only the focused knob consumes vertical wheel movement. An unfocused
  // knob must never edit audio when the user scrolls down the chain.
  wheel.current = (e) => {
    if (
      locked ||
      document.activeElement !== ref.current ||
      !e.deltaY ||
      e.ctrlKey ||
      e.shiftKey ||
      e.metaKey ||
      Math.abs(e.deltaX) > Math.abs(e.deltaY)
    )
      return;
    e.preventDefault();
    e.stopPropagation();
    const direction = e.deltaY < 0 ? 1 : -1;
    const next = quantize(scale.read(clamp(fraction + 0.01 * direction, 0, 1)));
    update(next === value ? quantize(value + direction * step) : next);
    clearTimeout(wheelEnd.current);
    wheelEnd.current = window.setTimeout(finishChange, 180);
  };
  useEffect(() => {
    const el = ref.current;
    const adjust = (event: WheelEvent) => wheel.current(event);
    el.addEventListener('wheel', adjust, { passive: false });
    return () => {
      el.removeEventListener('wheel', adjust);
      clearTimeout(wheelEnd.current);
    };
  }, []);
  return (
    <div
      data-lane-key={lane}
      className="device-knob"
      data-automated={automated || effective !== undefined}
      data-disabled={locked}
    >
      <span className="device-label" title={name}>
        {label}
      </span>
      <div className="device-dial-wrap">
        <button
          className="device-dial"
          type="button"
          ref={ref}
          role="slider"
          aria-label={name}
          aria-valuemin={min}
          aria-valuemax={max}
          aria-valuenow={value}
          aria-valuetext={readout}
          aria-orientation="vertical"
          disabled={locked}
          title={name + ' · ' + readout + ' · Drag up or down. Shift for fine changes.'}
          {...parameterReset(reset, locked)}
          onPointerDown={(e) => {
            if (locked || !canDrag(e) || e.button !== 0) return;
            e.currentTarget.focus({ preventScroll: true });
            const dial = e.currentTarget;
            let start = e.clientX - e.clientY;
            let f = fraction,
              last = value;
            const move = (event: PointerEvent) => {
              const here = event.clientX - event.clientY;
              f = clamp(f + (here - start) / (event.shiftKey ? 900 : 145), 0, 1);
              start = here;
              const v = quantize(scale.read(f));
              if (last !== v) {
                last = v;
                update(v);
              }
            };
            dial.dataset.drag = 'true';
            drag(
              e,
              move,
              (event) => {
                delete dial.dataset.drag;
                if (event.type !== 'pointerup' && last !== value) update(value);
              },
              undefined,
              true,
            );
          }}
          onKeyDown={(e) => {
            const direction =
              e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'PageUp'
                ? 1
                : e.key === 'ArrowLeft' || e.key === 'ArrowDown' || e.key === 'PageDown'
                  ? -1
                  : 0;
            if (direction) {
              e.preventDefault();
              update(quantize(value + direction * step * (e.key.startsWith('Page') ? 10 : 1)));
            } else if (e.key === 'Home' || e.key === 'End') {
              e.preventDefault();
              update(e.key === 'Home' ? min : max);
            } else if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              e.currentTarget.closest('.device-knob')?.querySelector('input')?.focus();
            } else if (e.key === 'Backspace' || e.key === 'Delete') {
              e.preventDefault();
              reset();
            }
          }}
          onKeyUp={finishChange}
          onBlur={() => {
            clearTimeout(wheelEnd.current);
            finishChange();
          }}
        >
          <svg viewBox="0 0 40 40" aria-hidden="true">
            <path d={track} className="device-arc" />
            {Math.abs(fraction - anchor) > 0.00001 && <path d={arc(anchor, fraction)} className="device-fill" />}
            <circle cx="20" cy="20" r="12.6" className="device-dial-face" />
            <path d="M20 10.2V16" transform={'rotate(' + angle(fraction) + ' 20 20)'} className="device-pointer" />
            {effective !== undefined && (
              <path d="M20 0V5" transform={'rotate(' + angle(scale.at(effective)) + ' 20 20)'} stroke="#087e6e" />
            )}
          </svg>
        </button>
        {automate && (
          <button
            type="button"
            className="device-automate"
            aria-label={'Automate ' + name}
            title={(automated || effective !== undefined ? 'Edit ' : 'Draw ') + name + ' automation'}
            onClick={automate}
          >
            <Spline size={13} />
          </button>
        )}
      </div>
      <div className="device-number" title={name + ' · ' + readout}>
        <NumericEntry
          label={name + ' value'}
          value={value}
          min={min}
          max={max}
          step={step}
          precision={precision}
          neutral={neutral}
          update={(n) => update(quantize(n))}
          disabled={locked}
        />
        <span aria-hidden="true">{shown}</span>
      </div>
    </div>
  );
}
