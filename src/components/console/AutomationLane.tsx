import { memo, useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import {
  clamp,
  snapped,
  stripFor,
  timecode,
  valueAt,
  withPoint,
  type Point,
  type Track,
} from '../../lib/console/model';
import {
  automationParameters,
  fraction,
  parameterAt,
  parameterLabel,
  type AutomationParameter,
} from '../../lib/console/automation';
import { editCurve, toggleAt, visibleCurve } from '../../lib/console/curveEdit';
import { mix, session, setSession, useConsole } from '../../lib/console/session';
import { transport, useTransport } from '../../lib/console/transport';
import { adjust, desk, inspect } from './desk';
import { drag } from './Controls';
import { editBlocked, toTime, type Viewport } from './timelineGestures';

const pointValue = (p: AutomationParameter, points: Point[], time: number) =>
  (p.toggle || p.discrete || p.choices ? toggleAt : valueAt)(points, time, p.value);

export function ParameterPicker({ track }: { track: Track }) {
  const lib = useConsole((s) => s.library);
  const tracks = useConsole((s) => s.project.tracks);
  const lane = useConsole((s) => s.automation[track.id]);
  const strip = stripFor(track, lib);
  const list = automationParameters(track, strip, tracks);
  const selected = list.find((p) => p.key === lane) ?? list[0];
  const groups = new Map<string, AutomationParameter[]>();
  for (const p of list) {
    if (!groups.has(p.group)) groups.set(p.group, []);
    groups.get(p.group).push(p);
  }
  return (
    <div className="lane-parameter" onClick={(e) => e.stopPropagation()}>
      <select
        value={selected.key}
        aria-label={'Automation parameter · ' + track.name}
        onChange={(e) => {
          const key = e.target.value;
          setSession((s) => ({ track: track.id, automation: { ...s.automation, [track.id]: key } }));
          adjust({ regionTool: false });
        }}
      >
        {Array.from(groups, ([group, params]) => (
          <optgroup key={group} label={group}>
            {params.map((p) => (
              <option key={p.key} value={p.key}>
                {strip.curves[p.key]?.length ? '● ' : ''}
                {p.label}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
      <button
        title={'Edit points · ' + track.name}
        aria-label={'Edit points · ' + track.name}
        onClick={() => inspect(track.id, 'Automation')}
      >
        •••
      </button>
    </div>
  );
}

function Reading({
  parameter: p,
  points,
  offset,
  visible,
}: {
  parameter: AutomationParameter;
  points: Point[];
  offset: number;
  visible: number;
}) {
  const span = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    let old = '';
    const refresh = () => {
      const label = parameterLabel(p, pointValue(p, points, transport().seconds));
      if (label !== old && span.current) span.current.textContent = old = label;
    };
    refresh();
    if (points.length > 1) return useTransport.subscribe(refresh);
  }, [p, points]);
  return (
    <span className="automation-reading" style={{ left: offset + 6, maxWidth: Math.max(1, visible - 12) }}>
      {p.group} · {p.label} <span ref={span} />
    </span>
  );
}

export const AutomationLane = memo(function AutomationLane({
  track,
  kind,
  view,
}: {
  track: Track;
  kind: string;
  view: Viewport;
}) {
  const lib = useConsole((s) => s.library);
  const strip = stripFor(track, lib);
  const params = automationParameters(track, strip, session().project.tracks);
  const p = params.find((p) => p.key === kind) ?? params[0];
  const points = strip.curves[p.key] ?? [];
  const { offset, visible, scale } = view;
  const [dragging, setDragging] = useState<Point>();
  const y = (v: number) => 100 - fraction(p, v) * 100;
  const x = (time: number) => time * scale - offset;
  const change = (next: Point[], gesture?: string) => {
    if (next === points || next.length > 50000) return;
    const curves = { ...strip.curves, [p.key]: next };
    if (!next.length && p.key !== 'gain' && p.key !== 'pan') delete curves[p.key];
    mix(track.id, { curves }, gesture);
  };
  function begin(e: PointerEvent<HTMLDivElement>) {
    if (e.button || !e.isPrimary || editBlocked()) return;
    setSession({ track: track.id, selected: [] });
    const rect = e.currentTarget.getBoundingClientRect();
    const hit = Number((e.target as HTMLElement).dataset.point ?? -1);
    const mode = e.altKey ? 'erase' : desk().drawTool;
    if (e.altKey && hit >= 0) {
      e.stopPropagation();
      change(points.filter((_, i) => i !== hit));
      return;
    }
    const pointer = (event: Pick<PointerEvent, 'clientX' | 'clientY' | 'shiftKey'>): Point => ({
      time: snapped(toTime(event, view), session().project, event.shiftKey),
      value: parameterAt(p, 1 - (event.clientY - rect.top - 10) / Math.max(1, rect.height - 20)),
    });
    const start = pointer(e);
    const path: Point[] = [];
    let next = points;
    const put = (event: Point) => {
      const source = mode === 'point' || mode === 'line' ? points : next;
      next = editCurve(source, path, mode, hit, start, event, 1 / scale);
      if (next !== source) change(next, 'timeline');
      setDragging(event);
    };
    if (hit < 0 || mode !== 'point') put(start);
    else setDragging(points[hit]);
    drag(
      e,
      (ev) => put(pointer(ev)),
      () => setDragging(undefined),
      view.scroller.current,
    );
  }
  const { plot, handles } = visibleCurve(points, (offset - 16) / scale, (offset + visible + 16) / scale, scale);
  let last = plot[0]?.value ?? p.value;
  const path = ['M -16 ' + y(last)];
  for (const point of plot) {
    const left = x(point.time);
    if (p.toggle || p.discrete || p.choices) path.push('L ' + left + ' ' + y(last));
    path.push('L ' + left + ' ' + y(point.value));
    last = point.value;
  }
  path.push('L ' + (visible + 16) + ' ' + y(last));
  return (
    <div className="automation-lane" aria-label={p.key + ' automation for ' + track.name} onPointerDown={begin}>
      <Reading parameter={p} points={points} offset={offset} visible={visible} />
      <div className="automation-plot" style={{ left: offset, width: visible }}>
        <svg viewBox={'0 0 ' + visible + ' 100'} preserveAspectRatio="none" aria-hidden="true">
          <line
            x1="0"
            x2={visible}
            y1={y(p.value)}
            y2={y(p.value)}
            vectorEffect="non-scaling-stroke"
            strokeDasharray="4 3"
            stroke="#71798d"
            opacity=".55"
          />
          <path
            d={path.join(' ')}
            vectorEffect="non-scaling-stroke"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
          />
        </svg>
        {handles.map((i) => {
          const point = points[i];
          const remove = () => change(points.filter((_, j) => j !== i));
          return (
            <button
              data-point={i}
              key={i}
              aria-label={'Remove ' + p.key + ' point ' + (i + 1)}
              title={timecode(point.time, true) + ' · ' + parameterLabel(p, point.value) + ' · Alt-click to remove'}
              style={{ left: x(point.time), top: y(point.value) + '%' }}
              onClick={(e) => {
                if (!e.detail) remove();
              }}
              onKeyDown={(e) => {
                if (e.key === 'Delete' || e.key === 'Backspace') {
                  e.preventDefault();
                  remove();
                  return;
                }
                if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return;
                e.preventDefault();
                const bump = e.shiftKey ? 10 : 1;
                const dt = ((+(e.key === 'ArrowRight') - +(e.key === 'ArrowLeft')) * bump) / scale;
                const dv = (+(e.key === 'ArrowUp') - +(e.key === 'ArrowDown')) * p.step * bump;
                change(
                  withPoint(
                    points,
                    {
                      time: clamp(point.time + dt, 0, view.extent),
                      value: clamp(+(point.value + dv).toFixed(6), p.min, p.max),
                    },
                    i,
                  ),
                );
              }}
            />
          );
        })}
        {dragging && (
          <output style={{ left: clamp(x(dragging.time), 68, visible - 68) }}>
            {timecode(dragging.time, true)} · {parameterLabel(p, dragging.value)}
          </output>
        )}
      </div>
    </div>
  );
});
