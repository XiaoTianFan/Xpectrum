import { useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { Plus, RotateCcw, Trash2 } from 'lucide-react';
import { parameterReset } from '../parameterReset';
import { crossoverLimits, bandValueAt } from '../../lib/processors/stereoWidth';
import { LiveSpectrum } from './LiveSpectrum';
import { Slider } from './Controls';

type Band = { hz: number; initialHz: number; amount: number };
type Handle = { index: number; field: 'hz' | 'amount' };
const clamp = (x: number, min: number, max: number) => Math.min(max, Math.max(min, x));
const label = (hz: number) => (hz >= 1000 && !(hz % 100) ? hz / 1000 + 'k' : String(hz));
const low = 12;
const x0 = 38,
  x1 = 286,
  y0 = 22,
  y1 = 126;

function BandGraph({
  drive,
  bands,
  rate,
  selected,
  select,
  edit,
  reset,
}: {
  drive: boolean;
  bands: Band[];
  rate: number;
  selected: number;
  select: (i: number) => void;
  edit: (handle: Handle, value: number) => void;
  reset: (handle: Handle) => void;
}) {
  const max = drive ? 24 : 200;
  const unit = drive ? ' dB' : '%';
  const y = (value: number) => y1 - (value / max) * (y1 - y0);
  const nyquist = rate / 2;
  const x = (hz: number) => x0 + ((x1 - x0) * Math.log(Math.max(low, hz) / low)) / Math.log(nyquist / low);
  const freq = (pos: number) => low * (nyquist / low) ** ((pos - x0) / (x1 - x0));
  const right = (i: number) => x(bands[i + 1]?.hz ?? nyquist);
  const lastHandle = useRef<Handle>(null);
  const [active, setActive] = useState<(Handle & { offset: number }) | null>(null);
  const graph = useRef<SVGSVGElement>(null);
  useLayoutEffect(() => {
    graph.current.scrollIntoView({ block: 'nearest' });
  }, []);
  const band = active && bands[active.index];
  const divider = active && active.field === 'hz';
  const position = (e: PointerEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return [((e.clientX - rect.left) * 300) / rect.width, ((e.clientY - rect.top) * 154) / rect.height];
  };
  const points = Array.from({ length: x1 - x0 + 1 }, (_, i) => {
    const sx = x0 + i;
    return sx + ',' + y(bandValueAt(bands, freq(sx), rate, (b) => b.amount)).toFixed(2);
  }).join(' ');
  return (
    <svg
      ref={graph}
      viewBox="0 0 300 154"
      className="width-graph"
      role="img"
      aria-label={
        drive
          ? 'Saturation drive by frequency with live playback spectrum. Drag circles vertically for drive and dividers horizontally for crossover frequency.'
          : 'Stereo width by frequency with live playback spectrum. Drag circles vertically for width and dividers horizontally for crossover frequency.'
      }
      {...parameterReset(() => {
        const handle = lastHandle.current;
        if (handle && bands[handle.index]) reset(handle);
      })}
      onPointerDown={(e) => {
        if (!e.isPrimary || e.button !== 0 || e.currentTarget.closest('fieldset:disabled')) return;
        lastHandle.current = null;
        const [cx, cy] = position(e);
        const divider = (e.target as Element).closest('[data-divider]');
        const dot = (e.target as Element).closest('[data-band]');
        if (!divider && !dot && (cx < x0 || cx > x1 || cy < y0 || cy > y1)) return;
        const index = divider
          ? Number(divider.getAttribute('data-divider'))
          : dot
            ? Number(dot.getAttribute('data-band'))
            : bands.findIndex((_, i) => cx <= right(i));
        if (index < 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        // Keep a finger's original grab point within the enlarged hit target.
        const offset = divider ? cx - x(bands[index].hz) : dot ? cy - y(bands[index].amount) : 0;
        lastHandle.current = { index, field: divider ? 'hz' : 'amount' };
        setActive({ ...lastHandle.current, offset });
        select(index);
      }}
      onPointerMove={(e) => {
        if (!active || !band || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
        const [cx, cy] = position(e);
        edit(active, divider ? freq(cx - active.offset) : ((y1 - cy + active.offset) * max) / (y1 - y0));
      }}
      onLostPointerCapture={() => setActive(null)}
      onPointerCancel={() => {
        lastHandle.current = null;
        setActive(null);
      }}
    >
      <rect
        x={x(bands[selected].hz)}
        y={y0}
        width={right(selected) - x(bands[selected].hz)}
        height={y1 - y0}
        fill="#e2eaff"
      />
      {[0, max / 4, max / 2, max * 0.75, max].map((n) => (
        <g key={n}>
          <path
            d={'M' + x0 + ' ' + y(n) + 'H' + x1}
            stroke={n === max / 2 ? '#969ba6' : '#dddeda'}
            strokeDasharray={n === max / 2 ? '3 3' : undefined}
          />
          {n % (max / 2) === 0 && (
            <text x={x0 - 6} y={y(n) + 4} textAnchor="end">
              {n}
              {unit}
            </text>
          )}
        </g>
      ))}
      {[20, 100, 1000, 10000]
        .filter((hz) => hz < nyquist)
        .map((hz) => (
          <g key={hz}>
            <path d={'M' + x(hz) + ' ' + y0 + 'V' + y1} stroke="#dededb" />
            <text x={x(hz)} y="146" textAnchor="middle">
              {label(hz)}
            </text>
          </g>
        ))}
      <LiveSpectrum low={low} high={nyquist} x0={x0} x1={x1} y0={y0} y1={y1} />
      <polyline points={points} fill="none" stroke="#002fa7" strokeWidth="2.4" strokeLinejoin="round" />
      {bands.map(
        (b, i) =>
          i > 0 && (
            <g key={i} data-divider={i} transform={'translate(' + x(b.hz) + ' 0)'} style={{ cursor: 'ew-resize' }}>
              <path d={'M0 11V' + y1} stroke="#00745c" strokeWidth="1.6" strokeDasharray="4 2" />
              <path d="M-7 5H7V14L0 20L-7 14Z" fill="#00745c" />
              <path d="M-2 8V13M2 8V13" stroke="white" />
              <rect x="-10" width="20" height={y1 + 3} fill="transparent" />
            </g>
          ),
      )}
      {bands.map((b, i) => {
        const w = right(i) - x(b.hz);
        return (
          <g
            key={i}
            data-band={i}
            transform={'translate(' + (right(i) - w / 2) + ' ' + y(b.amount) + ')'}
            style={{ cursor: 'ns-resize' }}
          >
            <circle
              r={Math.min(w / 2, i === selected ? 10 : 8)}
              fill={i === selected ? '#002fa7' : 'white'}
              stroke="#002fa7"
              strokeWidth="1.5"
            />
            {w > 18 && (
              <text textAnchor="middle" y="4" fill={i === selected ? 'white' : '#002fa7'}>
                {i + 1}
              </text>
            )}
            <rect x={-Math.min(w / 2, 16)} y="-17" width={Math.min(w, 32)} height="34" fill="transparent" />
          </g>
        );
      })}
      {band && (
        <g
          pointerEvents="none"
          transform={
            'translate(' +
            clamp(divider ? x(band.hz) : (x(band.hz) + right(active.index)) / 2, 42, 258) +
            ' ' +
            (divider || band.amount > max / 2 ? 104 : 29) +
            ')'
          }
        >
          <rect x="-36" y="-11" width="72" height="22" rx="5" fill={divider ? '#006854' : '#002fa7'} />
          <text textAnchor="middle" y="4" fill="white">
            {divider ? band.hz + ' Hz' : band.amount + unit}
          </text>
        </g>
      )}
    </svg>
  );
}

export function BandEditor<T extends Band>({
  bands,
  rate,
  change,
  reset,
  drive = false,
  extra,
  selection,
}: {
  bands: T[];
  rate: number;
  change: (bands: T[]) => void;
  reset: () => void;
  drive?: boolean;
  extra?: (index: number) => ReactNode;
  selection: [number, (index: number) => void];
}) {
  const [index, select] = selection;
  const selected = Math.max(0, Math.min(index, bands.length - 1));
  const max = drive ? 24 : 200,
    base = drive ? 0 : 100;
  const unit = drive ? 'dB' : '%';
  function edit({ index, field }: Handle, next: number) {
    const { min, max: upper } = field === 'amount' ? { min: 0, max } : crossoverLimits(bands, index, rate);
    const n = clamp(Math.round(next), min, upper);
    if (bands[index][field] === n) return;
    change(bands.map((b, i) => (i === index ? { ...b, [field]: n } : b)));
  }
  function neutral(i: number) {
    const { min, max } = crossoverLimits(bands, i, rate);
    return clamp(bands[i].initialHz, min, max);
  }
  function split() {
    const prev = bands[selected];
    const next = [...bands];
    const hz = Math.round(Math.sqrt((prev.hz || low) * (bands[selected + 1]?.hz ?? rate / 2)));
    next.splice(selected + 1, 0, { ...prev, hz, initialHz: hz });
    const { min, max } = crossoverLimits(next, selected + 1, rate);
    if (min > max) return null;
    next[selected + 1].initialHz = next[selected + 1].hz = clamp(hz, min, max);
    return next;
  }
  const added = bands.length < 6 ? split() : null;
  const remove = () => {
    const next = bands.filter((_, i) => i !== selected);
    if (!selected) next[0] = { ...next[0], hz: 0, initialHz: 0 };
    select(Math.max(0, selected - 1));
    change(next);
  };
  return (
    <>
      <BandGraph
        drive={drive}
        bands={bands}
        rate={rate}
        selected={selected}
        select={select}
        edit={edit}
        reset={(h) => edit(h, h.field === 'amount' ? base : neutral(h.index))}
      />
      <div className="width-tabs" role="group" aria-label={drive ? 'Saturation bands' : 'Width bands'}>
        {bands.map((b, i) => (
          <button key={i} aria-pressed={i === selected} aria-label={'Band ' + (i + 1)} onClick={() => select(i)}>
            {i + 1}
            <span>
              {b.amount}
              {unit}
            </span>
          </button>
        ))}
      </div>
      <div className="width-range">
        <span>
          {bands[selected].hz || 'DC'} – {bands[selected + 1]?.hz ?? rate / 2} Hz
        </span>
        <button
          aria-label="Reset bands"
          onClick={() => {
            select(0);
            reset();
          }}
        >
          <RotateCcw size={13} /> Reset bands
        </button>
      </div>
      {extra?.(selected)}
      <Slider
        name={'Band ' + (selected + 1) + (drive ? ' drive' : ' width')}
        unit={unit}
        min={0}
        max={max}
        value={bands[selected].amount}
        neutral={base}
        change={(n) => edit({ index: selected, field: 'amount' }, n)}
      />
      {[selected, selected + 1].map(
        (i) =>
          i > 0 &&
          i < bands.length && (
            <div key={i}>
              <Slider
                name={i === selected ? 'Lower crossover' : 'Upper crossover'}
                unit="Hz"
                log
                {...crossoverLimits(bands, i, rate)}
                value={bands[i].hz}
                neutral={neutral(i)}
                change={(hz) => edit({ index: i, field: 'hz' }, hz)}
              />
            </div>
          ),
      )}
      <div className="fx-buttons">
        <button
          disabled={!added}
          onClick={() => {
            change(added);
            select(selected + 1);
          }}
        >
          <Plus size={14} />
          Split band
        </button>
        <button disabled={bands.length <= 2} onClick={remove}>
          <Trash2 size={14} />
          Remove band
        </button>
      </div>
    </>
  );
}
