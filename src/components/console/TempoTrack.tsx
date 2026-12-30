import { memo, useRef, useState, type PointerEvent } from 'react';
import { EyeOff, Gauge, MousePointer2, Pencil, Trash2 } from 'lucide-react';
import { clamp, maxTime, snapped, timecode, type AudioFollow, type Track } from '../../lib/console/model';
import { commit, session, useConsole } from '../../lib/console/session';
import { bpmAt, maxBpm, minBpm, pulse, tempoLimit, type Pulse, type TempoPoint } from '../../lib/console/tempo';
import { followAudio, setTempo, showTempo } from '../../lib/console/tempoEdit';
import { useTransport } from '../../lib/console/transport';
import { useAppStore } from '../../store';
import { editBlocked, type Viewport } from './timelineGestures';
import { adjust, desk } from './desk';
import './tempoTrack.css';

export const tempoHeight = 146;
function warn(e: unknown) {
  useAppStore.getState().setProcessingWarning((e as Error).message);
}

export function toggleTempo(visible: boolean) {
  if (editBlocked()) return;
  commit(visible ? 'Show tempo track' : 'Hide tempo track', (p) => showTempo(p, visible));
  if (visible) {
    if (desk().pane === 'mixer') adjust({ pane: 'both' });
    requestAnimationFrame(() => document.querySelector('.arrange-scroll')?.scrollTo({ top: 0 }));
  }
}

export function editTempo(next: Pulse) {
  if (editBlocked()) return;
  try {
    commit('Edit tempo', (p) => setTempo(p, session().library, next));
  } catch (e) {
    warn(e);
  }
}

export function TempoReadout() {
  const clock = useConsole((s) => pulse(s.project));
  const bpm = useTransport((s) => +bpmAt(clock, s.seconds).toFixed(1));
  return (
    <span className="tempo-value" data-map={typeof clock !== 'number' && clock.length > 1}>
      {bpm}
    </span>
  );
}

export function AudioTimebase({ track }: { track: Track }) {
  const follow = track.followTempo;
  const bpm = useConsole((s) => s.project.bpm);
  function update(value?: AudioFollow) {
    if (editBlocked()) return;
    try {
      commit('Audio tempo follow', (p) => followAudio(p, session().library, track.id, value));
    } catch (e) {
      warn(e);
    }
  }
  return (
    <>
      <label className={follow ? '' : 'field-wide'}>
        Tempo follow
        <select
          value={follow?.mode ?? 'off'}
          onChange={(e) => {
            const mode = e.target.value;
            update(mode === 'off' ? undefined : { bpm: follow?.bpm ?? bpm, mode: mode as AudioFollow['mode'] });
          }}
        >
          <option value="off">Off · fixed time</option>
          <option value="music">Music · keep pitch</option>
          <option value="rhythm">Rhythm · transients</option>
          <option value="tape">Tape · vary pitch</option>
        </select>
      </label>
      {follow && (
        <label>
          Source BPM
          <Numeric
            value={follow.bpm}
            label="Source BPM"
            min={minBpm}
            max={maxBpm}
            step={0.01}
            change={(bpm) => update({ ...follow, bpm })}
          />
        </label>
      )}
    </>
  );
}

function Numeric({
  label,
  value,
  min,
  max,
  step,
  change,
  disabled = false,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  change: (value: number) => void;
  disabled?: boolean;
}) {
  const [draft, set] = useState<string>();
  return (
    <input
      disabled={disabled}
      aria-label={label}
      type="number"
      inputMode="decimal"
      min={min}
      max={max}
      step={step}
      value={draft ?? +value.toFixed(3)}
      onChange={(e) => set(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          e.currentTarget.blur();
        }
        if (e.key === 'Escape') {
          e.stopPropagation();
          set(undefined);
        }
      }}
      onBlur={(e) => {
        const n = e.currentTarget.valueAsNumber;
        set(undefined);
        if (Number.isFinite(n) && draft !== undefined && n !== value) change(clamp(n, min, max));
      }}
    />
  );
}

type Drag = {
  id: number;
  original: TempoPoint[];
  draft: TempoPoint[];
  index: number;
  low: number;
  high: number;
  point: TempoPoint;
  x: number;
  y: number;
  stroke: TempoPoint[];
  moved: boolean;
  newPoint: boolean;
};
const gap = 0.001;
const roundTime = (t: number) => +t.toFixed(3);
const roundBpm = (bpm: number) => +clamp(bpm, minBpm, maxBpm).toFixed(1);

// Keep an in-progress endpoint between committed pencil samples. A
// slow stroke must still accumulate distance on narrow screens.
function strokePoint(d: Drag, point: TempoPoint, pixelsPerSecond: number, final = false) {
  const previous = d.stroke.at(-1);
  const step = Math.max(gap, 7 / pixelsPerSecond);
  if (!final && Math.abs(point.time - previous.time) < step) return;
  const from = Math.min(previous.time, point.time),
    to = Math.max(previous.time, point.time);
  let keep = d.draft.filter((p) => p.time < from - gap / 2 || p.time > to + gap / 2);
  if (Math.abs(previous.time - point.time) >= gap - 1e-9) keep.push(previous);
  d.stroke.push(point);
  if (d.stroke.length >= 3) {
    const [a, b, c] = d.stroke.slice(-3);
    const t = (b.time - a.time) / (c.time - a.time);
    if (t > 0 && t < 1 && Math.abs(b.bpm - (a.bpm + (c.bpm - a.bpm) * t)) < 0.8) {
      d.stroke.splice(-2, 1);
      keep = keep.filter((p) => p.time !== b.time);
    }
  }
  d.draft = [...keep, point].sort((u, v) => u.time - v.time);
  d.index = d.draft.indexOf(point);
}

export const TempoTrack = memo(function TempoTrack({ view }: { view: Viewport }) {
  const points = useConsole((s) => s.project.tempo);
  const [preview, setPreview] = useState<TempoPoint[]>();
  const [current, select] = useState(0);
  const [pencil, setPencil] = useState(false);
  const [full, expand] = useState(false);
  const drag = useRef<Drag>(null);
  if (!points) return null;
  const active = preview ?? points;
  const index = Math.min(current, active.length - 1),
    selected = active[index];
  const tempos = points.map((point) => point.bpm);
  const low = full ? minBpm : Math.max(minBpm, Math.min(60, Math.floor(Math.min(...tempos) / 10) * 10 - 20));
  const high = full ? maxBpm : Math.min(maxBpm, Math.max(180, Math.ceil(Math.max(...tempos) / 10) * 10 + 20));
  const height = tempoHeight - 1,
    pad = 15,
    span = height - 2 * pad;
  const y = (value: number) => pad + ((high - value) * span) / (high - low);
  const x = (t: number) => t * view.scale - view.offset;
  const left = view.offset / view.scale,
    right = (view.offset + view.visible) / view.scale;
  const path = ['M 0 ' + y(bpmAt(active, left))];
  const dots = [];
  let lastLabel = -100,
    lastHandle = -100;
  for (let i = 0; i < active.length; i++) {
    const point = active[i];
    const px = x(point.time),
      py = y(point.bpm);
    if (px < -15) continue;
    if (px > view.visible + 15) break;
    if (px >= 0 && px <= view.visible) {
      if (active[i - 1]?.shape === 'step') path.push('H ' + px);
      path.push('L ' + px + ' ' + py);
    }
    if (px - lastHandle < 9 && i !== index) continue;
    const label = px - lastLabel > 72 && (i === index || Math.abs(x(selected.time) - px) > 60);
    if (label || i === index) lastLabel = px;
    lastHandle = px;
    dots.push(
      <button
        type="button"
        key={i}
        className="tempo-handle"
        data-index={i}
        data-endpoint={!i ? 'start' : point.time * view.scale >= view.extent * view.scale - 0.5 ? 'end' : undefined}
        aria-label={'Tempo point ' + (i + 1) + ' · ' + point.bpm + ' BPM at ' + timecode(point.time, true)}
        aria-pressed={i === index}
        title={point.bpm + ' BPM · ' + timecode(point.time, true)}
        style={{ left: px, top: py }}
        onClick={(e) => {
          if (!e.detail) select(i);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Delete' || e.key === 'Backspace') {
            e.preventDefault();
            e.stopPropagation();
            remove(i);
          }
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault();
            e.stopPropagation();
            change(i, { bpm: roundBpm(point.bpm + (e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 10 : 1)) });
          }
        }}
      >
        {(label || i === index) && (
          <span className={py < 27 ? 'below' : ''} data-end={point.time > view.extent - 50 / view.scale}>
            {+point.bpm.toFixed(1)}
          </span>
        )}
      </button>,
    );
  }
  path.push('L ' + view.visible + ' ' + y(bpmAt(active, right)));
  const min = index === 0 ? 0 : points[index - 1]?.time + gap;
  const max = Math.min(maxTime, (points[index + 1]?.time ?? maxTime + gap) - gap);
  function remove(i: number) {
    if (!i || preview) return;
    editTempo(points.filter((_, k) => k !== i));
    select(i - 1);
  }
  function change(i: number, values: Partial<TempoPoint>) {
    if (preview) return;
    editTempo(points.map((p, k) => (k === i ? { ...p, ...values } : p)));
  }
  function pointer(e: PointerEvent<HTMLDivElement>) {
    const r = e.currentTarget.getBoundingClientRect();
    const time = roundTime(
      clamp(snapped((e.clientX - r.left + view.offset) / view.scale, session().project, e.shiftKey), 0, view.extent),
    );
    const bpm = roundBpm(high - ((e.clientY - r.top - pad) * (high - low)) / span);
    return { time, bpm, shape: selected.shape };
  }
  function begin(e: PointerEvent<HTMLDivElement>) {
    if (editBlocked() || e.button !== 0 || drag.current) return;
    e.preventDefault();
    const hit = (e.target as Element).closest<HTMLElement>('[data-index]');
    const pt = pointer(e);
    if (pencil) {
      pt.shape = 'ramp';
      if (hit?.dataset.endpoint === 'start') pt.time = 0;
    }
    let i = !pencil && hit ? +hit.dataset.index : points.findIndex((p) => Math.abs(p.time - pt.time) < gap - 1e-9);
    const add = i === -1;
    if (add && points.length >= tempoLimit) return warn(new Error('Remove a tempo point to add more.'));
    const draft = points.slice();
    if (add) {
      i = points.findIndex((p) => p.time > pt.time);
      if (i === -1) i = points.length;
      draft.splice(i, 0, pt);
    } else if (pencil) draft[i] = pt;
    select(i);
    const point = draft[i];
    drag.current = {
      id: e.pointerId,
      original: points,
      draft,
      index: i,
      point,
      low,
      high,
      x: e.clientX,
      y: e.clientY,
      stroke: [pt],
      moved: false,
      newPoint: add || pencil,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
    setPreview(draft);
  }
  function move(e: PointerEvent<HTMLDivElement>) {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    if (!d.moved && Math.hypot(d.x - e.clientX, d.y - e.clientY) < 2) return;
    d.moved = true;
    const pt = pointer(e);
    if (pencil) {
      strokePoint(d, { ...pt, shape: 'ramp' }, view.scale);
      select(d.index);
    } else {
      const i = d.index;
      const desired = d.point.time + (e.clientX - d.x) / view.scale;
      const time = !i
        ? 0
        : clamp(
            roundTime(snapped(desired, session().project, e.shiftKey)),
            d.draft[i - 1].time + gap,
            (d.draft[i + 1]?.time ?? view.extent + gap) - gap,
          );
      const bpm = roundBpm(d.point.bpm + ((d.y - e.clientY) * (d.high - d.low)) / span);
      d.draft = d.draft.slice();
      d.draft[i] = { ...d.point, time, bpm };
    }
    setPreview(d.draft);
  }
  function end(e: PointerEvent<HTMLDivElement>, cancel = false) {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    if (!cancel && pencil && d.moved) {
      strokePoint(d, { ...pointer(e), shape: 'ramp' }, view.scale, true);
      select(d.index);
    }
    drag.current = null;
    setPreview(undefined);
    if (!cancel && session().project.tempo === d.original && (d.moved || d.newPoint)) editTempo(d.draft);
  }
  const pathData = path.join(' ');
  return (
    <div className="arrange-row tempo-row" style={{ height: tempoHeight }}>
      <div className="track-head tempo-head">
        <div>
          <Gauge size={17} />
          <strong>
            Tempo <small>BPM</small>
          </strong>
          <button aria-label="Hide tempo track" title="Hide tempo track" onClick={() => toggleTempo(false)}>
            <EyeOff size={16} />
          </button>
        </div>
        <div>
          <button
            title="Add or move points"
            aria-label="Tempo points"
            aria-pressed={!pencil}
            onClick={() => setPencil(false)}
          >
            <MousePointer2 size={15} />
          </button>
          <button
            title="Draw tempo curve"
            aria-label="Draw tempo curve"
            aria-pressed={pencil}
            onClick={() => setPencil(true)}
          >
            <Pencil size={14} />
          </button>
          <button
            title="Delete tempo point"
            aria-label="Delete tempo point"
            disabled={!index}
            onClick={() => remove(index)}
          >
            <Trash2 size={15} />
          </button>
          <button
            title={full ? 'Fit the tempo curve' : 'Show the full 20–400 BPM range'}
            aria-label="Full tempo scale"
            aria-pressed={full}
            onClick={() => expand(!full)}
          >
            {full ? 'Fit' : 'Full'}
          </button>
        </div>
        <div>
          <Numeric
            label="Tempo point BPM"
            value={selected.bpm}
            min={minBpm}
            max={maxBpm}
            step={0.1}
            change={(bpm) => change(index, { bpm })}
          />
          <select
            aria-label="Tempo transition"
            value={selected.shape}
            onChange={(e) => change(index, { shape: e.target.value as TempoPoint['shape'] })}
          >
            <option value="ramp">Ramp</option>
            <option value="step">Step</option>
          </select>
        </div>
        <div>
          <Numeric
            label="Tempo point time"
            value={selected.time}
            min={min}
            max={max}
            disabled={!index}
            step={0.01}
            change={(time) => change(index, { time })}
          />
          <span>sec</span>
        </div>
      </div>
      <div className="tempo-viewport">
        <div
          className="tempo-surface"
          style={{ left: view.offset, width: view.visible }}
          onPointerDown={begin}
          onPointerMove={move}
          onPointerUp={(e) => end(e)}
          onPointerCancel={(e) => end(e, true)}
          onLostPointerCapture={(e) => end(e, true)}
        >
          <svg width="100%" height={height} aria-hidden="true">
            {[0, 1, 2, 3, 4].map((i) => (
              <path
                key={i}
                d={'M0 ' + (pad + (i * span) / 4) + 'h' + view.visible}
                stroke="#12388822"
                strokeDasharray="3 4"
              />
            ))}
            <path d={pathData + ' V ' + height + ' H 0 Z'} fill="#0037b710" />
            <path d={pathData} fill="none" stroke="#0035aa" strokeWidth="2" />
          </svg>
          {dots}
        </div>
        <div
          className="tempo-scale"
          style={{ left: 'calc(var(--rail) + ' + Math.max(0, (view.screen ?? view.visible) - 38) + 'px)' }}
        >
          <span>{high}</span>
          <span>BPM</span>
          <span>{low}</span>
        </div>
      </div>
    </div>
  );
});
