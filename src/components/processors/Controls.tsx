import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { useAppStore } from '../../store';

export function Slider({ name, value, min, max, unit, step = 1, change, log = false, disabled = false }: {
  name: string; value: number; min: number; max: number; unit?: string; step?: number;
  change: (n: number) => void; log?: boolean; disabled?: boolean;
}) {
  const [draft, setDraft] = useState<string>(null);
  const digits = step < .01 ? 3 : step < .1 ? 2 : step < 1 ? 1 : 0;
  const update = (n: number) => change(Number(Math.min(max, Math.max(min, n)).toFixed(digits)));
  return <div className="fx-control" data-disabled={disabled}>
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
    <input type="range" aria-label={name + ' slider'} aria-valuetext={value + (unit ? ' ' + unit : '')}
      disabled={disabled} min={log ? Math.log(min) : min} max={log ? Math.log(max) : max}
      step={log ? .001 : step} value={log ? Math.log(value) : value}
      onChange={e => update(log ? Math.exp(e.target.valueAsNumber) : e.target.valueAsNumber)} />
  </div>;
}

export function Amount({ value, change }: { value: number; change: (amount: number) => void }) {
  const pointer = useRef<{ y: number; x: number; start: number }>(null);
  const update = (n: number) => change(Math.max(0, Math.min(100, Math.round(n))));
  const move = (e: PointerEvent) => {
    if (!pointer.current || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
    const { x, y, start } = pointer.current;
    update(start + (y-e.clientY + e.clientX-x) * (e.shiftKey ? .2 : 1));
  };
  const angle = (n: number) => (135 + n * 2.7) * Math.PI / 180;
  const point = (n: number, r: number) => [22+r*Math.cos(angle(n)),22+r*Math.sin(angle(n))];
  return <div className="eq-amount" role="slider" tabIndex={0} aria-valuemin={0} aria-valuemax={100}
    aria-label="EQ amount" aria-valuenow={value} aria-valuetext={value + '%'}
    title="EQ amount · Drag up or right. Double-click for 100%."
    onPointerDown={e => {
      if (!e.isPrimary) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      pointer.current = { x: e.clientX, y: e.clientY, start: value };
    }}
    onPointerMove={move} onLostPointerCapture={() => { pointer.current = null; }}
    onDoubleClick={() => update(100)}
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
