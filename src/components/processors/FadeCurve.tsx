import { useRef } from 'react';
import { fadeGain, type Fade } from '../../lib/processors/dynamics';
import { useAppStore } from '../../store';
import { parameterReset } from '../parameterReset';
import { Slider } from './Controls';

export function FadeCurve({ value }: { value: Fade }) {
  const drag = useRef<{ x: number; y: number; bend: number }>(null);
  const linear = value.curve === 'linear',
    rising = value.direction === 'in',
    bend = value.bend ?? 0;
  const change = (next: number) =>
    useAppStore.getState().setEffect({ ...value, bend: Math.max(-100, Math.min(100, Math.round(next))) });
  const y = (t: number, b = bend) => 86 - 76 * fadeGain(rising ? t : 1 - t, value.curve, b);
  const path = (b: number) =>
    Array.from({ length: 121 }, (_, i) => 10 + 2 * i + ',' + y(i / 120, b).toFixed(2)).join(' ');
  return (
    <>
      <svg
        className="fade-curve"
        viewBox="0 0 260 96"
        role="img"
        aria-label={'Fade ' + value.direction + ' curve'}
        data-adjustable={!linear}
        {...parameterReset(() => change(0), linear)}
        onPointerDown={(e) => {
          if (linear || !e.isPrimary || e.button !== 0 || e.currentTarget.closest('fieldset:disabled')) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { x: e.clientX, y: e.clientY, bend };
        }}
        onPointerMove={(e) => {
          const start = drag.current;
          if (!start || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
          const box = e.currentTarget.getBoundingClientRect();
          change(
            start.bend +
              200 * ((start.y - e.clientY) / box.height + ((rising ? 1 : -1) * (start.x - e.clientX)) / box.width),
          );
        }}
        onLostPointerCapture={() => {
          drag.current = null;
        }}
      >
        <path d="M10 10H250V86H10ZM10 48H250M130 10V86" fill="none" stroke="#e6e3de" />
        {!linear && bend !== 0 && <polyline points={path(0)} stroke="#94928d" strokeDasharray="3 3" fill="none" />}
        <polygon points={'10,86 ' + path(bend) + ' 250,86'} fill="#002fa710" />
        <polyline points={path(bend)} stroke="#002fa7" strokeWidth="2" fill="none" />
        {!linear && <circle cx={130} cy={y(0.5)} r="6" fill="#002fa7" stroke="white" strokeWidth="2" />}
      </svg>
      {!linear && (
        <>
          <Slider name="Curvature" unit="%" min={-100} max={100} neutral={0} value={bend} change={change} />
          <p>Drag the curve to bend the fade. Double-tap to reset.</p>
        </>
      )}
    </>
  );
}
