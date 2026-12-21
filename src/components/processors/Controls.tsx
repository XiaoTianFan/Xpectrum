import { positionOptions } from './optionMenu';
import { useLayoutEffect, useEffect, useRef, useState, type PointerEvent } from 'react';
import { ChevronDown } from 'lucide-react';
import { finishParameterTap, parameterReset } from '../parameterReset';
import { useAppStore } from '../../store';

// A native picker takes over the screen on the first tap. Keep the
// value in place so that the second tap still reaches the same control.
export function Choice<T extends string | number>({ name, value, neutral, options, change, floating }: {
  floating?: boolean; name: string; value: T; neutral: T; options: [T, string][]; change: (next: T) => void;
}) {
  const [open, setOpen] = useState(false);
  const host = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  // On touch, a synthesized click can follow the reset and reopen the
  // picker. Ignore that click, without delaying a new pointer or keyboard.
  const justReset = useRef(false);
  const search = useRef({ text: '', at: 0 });
  useLayoutEffect(() => {
    if (!open || !floating) return;
    search.current.text = '';
    return positionOptions(list.current, trigger.current);
  }, [open, floating]);
  const choose = (next: T) => {
    finishParameterTap(trigger.current);
    if (next !== value) change(next);
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  };
  useEffect(() => {
    if (!open) return;
    const outside = (e: Event) => { if (!host.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('focusin', outside);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('focusin', outside);
    };
  }, [open]);
  const label = options.find(([key]) => key === value)?.[1] ?? 'Choose a range';
  return <div className="fx-choice" ref={host} onKeyDown={e => {
    if (open && e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      choose(value);
    } else if (open && floating && !e.metaKey && !e.ctrlKey && !e.altKey &&
        (e.key === 'Home' || e.key === 'End' || /^[a-z0-9]$/i.test(e.key))) {
      e.preventDefault();
      e.stopPropagation();
      const items = Array.from<HTMLButtonElement>(list.current.querySelectorAll('[data-option]'));
      const query = search.current;
      if (e.key === 'Home' || e.key === 'End') {
        query.text = '';
        items[e.key === 'Home' ? 0 : items.length - 1]?.focus();
      } else {
        const key = e.key.toLowerCase();
        query.text = (e.timeStamp - query.at > 800 ? '' : query.text) + key;
        query.at = e.timeStamp;
        const find = () => items.find(i => i.textContent.toLowerCase().startsWith(query.text));
        const match = find();
        if (!match) query.text = key;
        (match ?? find())?.focus();
      }
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const items = Array.from<HTMLButtonElement>(host.current.querySelectorAll<HTMLButtonElement>('[data-option]'));
      if (!open) setOpen(true);
      else if (items.length) {
        const current = items.indexOf(e.target as HTMLButtonElement);
        const next = current < 0 ? Math.max(0, options.findIndex(([key]) => key === value)) :
          (current + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
        items[next].focus();
      }
    }
  }}>
    <button ref={trigger} aria-label={name + ', ' + label} aria-expanded={open}
      title="Double-click or double-tap to reset"
      {...parameterReset(() => { justReset.current = true; choose(neutral); })}
      onPointerDown={() => { justReset.current = false; }}
      onClick={e => { if (!e.detail || !justReset.current) setOpen(!open); }}><span>{label}</span><ChevronDown size={14}/></button>
    {open && <div ref={list} role="group" aria-label={name}>
      {options.map(([key, text]) => <button key={key} data-option="" aria-pressed={key === value}
        onClick={() => choose(key)}>{text}</button>)}
    </div>}
  </div>;
}

export function Slider({ name, value, neutral, min, max, unit, step = 1, change, log = false, disabled = false, numberOnly = false }: {
  name: string; value: number; neutral: number; min: number; max: number; unit?: string; step?: number;
  change: (n: number) => void; log?: boolean; disabled?: boolean; numberOnly?: boolean;
}) {
  const [draft, setDraft] = useState<string>(null);
  const digits = step < .01 ? 3 : step < .1 ? 2 : step < 1 ? 1 : 0;
  const update = (n: number) => change(Number(Math.min(max, Math.max(min, n)).toFixed(digits)));
  return <div className="fx-control" data-disabled={disabled}
    title={'Double-click or double-tap to reset to ' + Number(neutral.toFixed(digits)) + (unit ? ' ' + unit : '')}
    {...parameterReset(() => { setDraft(null); change(neutral); }, disabled)}>
    <label>
      <span>{name}</span>
      <input type="number" aria-label={name} value={draft ?? value} min={min} max={max} step={step} disabled={disabled}
        onFocus={e => e.currentTarget.select()}
        onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }}
        onBlur={e => {
          const n = e.target.valueAsNumber;
          if (Number.isFinite(n) && (n < min || n > max)) update(n);
          setDraft(null);
        }}
        onChange={e => {
          const n = e.target.valueAsNumber;
          setDraft(e.target.value);
          if (n >= min && n <= max) update(n);
        }} />
      {unit && <small>{unit}</small>}
    </label>
    {!numberOnly && <input type="range" aria-label={name + ' slider'} aria-valuetext={value + (unit ? ' ' + unit : '')}
      disabled={disabled} min={log ? Math.log(min) : min} max={log ? Math.log(max) : max}
      step={log ? .001 : step} value={log ? Math.log(value) : value}
      onChange={e => update(log ? Math.exp(e.target.valueAsNumber) : e.target.valueAsNumber)} />}
  </div>;
}

export function Amount({ value, change, disabled = false }: { disabled?: boolean; value: number; change: (amount: number) => void }) {
  const pointer = useRef<{ y: number; x: number; start: number }>(null);
  const update = (n: number) => change(Math.max(0, Math.min(100, Math.round(n))));
  const move = (e: PointerEvent) => {
    if (!pointer.current || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
    const { x, y, start } = pointer.current;
    update(start + (y-e.clientY + e.clientX-x) * (e.shiftKey ? .2 : 1));
  };
  const angle = (n: number) => (135 + n * 2.7) * Math.PI / 180;
  const point = (n: number, r: number) => [22+r*Math.cos(angle(n)),22+r*Math.sin(angle(n))];
  return <div className="eq-amount" role="slider" aria-disabled={disabled} inert={disabled} tabIndex={disabled ? -1 : 0} aria-valuemin={0} aria-valuemax={100}
    aria-label="EQ amount" aria-valuenow={value} aria-valuetext={value + '%'}
    title="EQ amount · Drag up or right. Double-click or double-tap for 100%."
    onPointerDown={e => {
      if (!e.isPrimary) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      pointer.current = { x: e.clientX, y: e.clientY, start: value };
    }}
    onPointerMove={move} onLostPointerCapture={() => { pointer.current = null; }}
    {...parameterReset(() => update(100))}
    onKeyDown={e => {
      const steps = { ArrowUp: 1, ArrowRight: 1, ArrowLeft: -1, ArrowDown: -1, PageUp: 10, PageDown: -10, Home: -100, End: 100 };
      if (steps[e.key]) { e.preventDefault(); update(value + steps[e.key]); }
    }}>
    <svg viewBox="0 0 44 39" aria-hidden="true">
      <path d={'M '+point(0,18)+' A 18 18 0 1 1 '+point(100,18)} fill="none" stroke="#d1cec7" strokeWidth="3" strokeLinecap="round" />
      <path d={'M '+point(0,18)+' A 18 18 0 '+(value>66.66 ? 1 : 0)+' 1 '+point(value,18)}
        fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
      <circle cx="22" cy="22" r="13" fill="#fff" stroke="#c6c2bb"/>
      <path d={'M '+point(value,5)+' L '+point(value,11)} stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" />
    </svg>
    <span>{value}%</span>
  </div>;
}

export function PlayheadReduction({ gain, step }: { gain: Float32Array; step: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const element = ref.current;
    const update = () => {
      const s = useAppStore.getState();
      const length = s.audioHistory[s.currentHistoryIndex]?.audioBuffer.length;
      const index = Math.min(gain.length-1, Math.floor(length*s.playheadProgress/(step*100)));
      const v = gain[index];
      const text = v > 0 ? (20*Math.log10(v)).toFixed(1) + ' dB' : '−∞ dB';
      if (element.textContent !== text) element.textContent = text;
    };
    update();
    return useAppStore.subscribe(update);
  }, [gain,step]);
  return <span ref={ref} />;
}
