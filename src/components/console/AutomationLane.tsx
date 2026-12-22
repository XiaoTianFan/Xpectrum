import { memo, useLayoutEffect, useRef, useState, useMemo, type PointerEvent } from 'react';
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
import { useShallow } from 'zustand/react/shallow';
import { mix, session, setSession, useConsole } from '../../lib/console/session';
import { transport, useTransport } from '../../lib/console/transport';
import { adjust, inspect } from './desk';
import { drag } from './Controls';
import { DrawingTools } from './TimelineTools';
import { editBlocked, toTime, type Viewport } from './timelineGestures';

const pointValue = (p: AutomationParameter, points: Point[], time: number) =>
  (p.toggle || p.discrete || p.choices ? toggleAt : valueAt)(points, time, p.value);

function selectParameter(id: string, key: string) {
  setSession((s) => ({ track: id, automation: { ...s.automation, [id]: key } }));
  adjust({ regionTool: false });
}

function activeParameter(list: AutomationParameter[], requested: string, curves: Record<string, Point[]>) {
  return list.find((p) => p.key === requested) ?? list.find((p) => curves[p.key]?.length) ?? list[0];
}

// Assign hues before putting the active curve last in paint order. Swapping
// the edited parameter changes emphasis, never its identity in the legend.
const hues = [222, 19, 163, 292, 348, 190, 87, 251, 42, 319];
function curveColor(index: number, active: boolean) {
  const hue = hues[index % hues.length] + Math.floor(index / hues.length) * 11;
  const saturation = active ? 89 : 57 + ((index * 7) % 13);
  return 'hsl(' + hue + ' ' + saturation + '% ' + (active ? '34%' : '38%') + ')';
}
function curvePoints(p: AutomationParameter, plot: Point[], view: Viewport) {
  const y = (value: number) => 100 - 100 * fraction(p, value);
  let last = plot[0]?.value ?? p.value;
  const path = ['M -16 ' + y(last)];
  for (const point of plot) {
    const left = point.time * view.scale - view.offset;
    if (p.toggle || p.discrete || p.choices) path.push('L ' + left + ' ' + y(last));
    path.push('L ' + left + ' ' + y(point.value));
    last = point.value;
  }
  path.push('L ' + (view.visible + 16) + ' ' + y(last));
  return path.join(' ');
}

type BackgroundProps = {
  parameter: AutomationParameter;
  points: Point[];
  view: Viewport;
  color: string;
  index: number;
};
const BackgroundCurve = memo(
  function BackgroundCurve({ parameter: p, points, view, color, index }: BackgroundProps) {
    const { offset, visible, scale } = view;
    const { plot } = visibleCurve(points, (offset - 16) / scale, (offset + visible + 16) / scale, scale, false);
    return (
      <path
        data-curve={p.key}
        d={curvePoints(p, plot, view)}
        fill="none"
        vectorEffect="non-scaling-stroke"
        stroke={color}
        strokeWidth={1.8}
        opacity={0.85}
        strokeDasharray={index % 2 ? '7 3' : '3 2'}
        strokeDashoffset={index * 2}
      />
    );
  },
  (a, b) =>
    a.points === b.points &&
    a.view === b.view &&
    a.color === b.color &&
    a.index === b.index &&
    a.parameter.key === b.parameter.key,
);

// Only a send destination's name affects another track's list. Moving a
// fader or drawing a point shouldn't rebuild every open lane and picker.
function useParameters(track: Track) {
  const lib = useConsole((s) => s.library);
  const names = useConsole(
    useShallow((s) => track.sends.map((send) => s.project.tracks.find((t) => t.id === send.to)?.name)),
  );
  const strip = stripFor(track, lib);
  const params = useMemo(
    () =>
      automationParameters(
        track,
        strip,
        track.sends.map(({ to }, i) => ({ id: to, name: names[i] })),
      ),
    [track, strip, names],
  );
  return { params, strip };
}

export function ParameterPicker({ track }: { track: Track }) {
  const lane = useConsole((s) => s.automation[track.id]);
  const { strip, params: list } = useParameters(track);
  const selected = activeParameter(list, lane, strip.curves);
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
        title={selected.group + ' · ' + selected.label}
        onChange={(e) => selectParameter(track.id, e.target.value)}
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
      <DrawingTools track={track} />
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

function Reading({ parameter: p, points }: { parameter: AutomationParameter; points: Point[] }) {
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
    <span className="automation-reading">
      {p.group !== 'Channel' && p.group + ' · '}
      {p.label} <span ref={span} />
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
  const { strip, params } = useParameters(track);
  const p = activeParameter(params, kind, strip.curves);
  const keys = Object.keys(strip.curves);
  const activeIndex = keys.indexOf(p.key);
  const ink = curveColor(activeIndex < 0 ? keys.length : activeIndex, true);
  const others = params.flatMap((q) => {
    const data = strip.curves[q.key];
    if (q === p || !data?.length) return [];
    const index = keys.indexOf(q.key);
    return [{ parameter: q, points: data, color: curveColor(index, false), index }];
  });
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
    const rect = e.currentTarget.querySelector('.automation-plot').getBoundingClientRect();
    const hit = Number((e.target as HTMLElement).dataset.point ?? -1);
    const mode = e.altKey ? 'erase' : (session().laneTools[track.id]?.drawing ?? 'point');
    if (e.altKey && hit >= 0) {
      e.stopPropagation();
      change(points.filter((_, i) => i !== hit));
      return;
    }
    const pointer = (event: Pick<PointerEvent, 'clientX' | 'clientY' | 'shiftKey'>): Point => ({
      time: snapped(toTime(event, view), session().project, event.shiftKey),
      value: parameterAt(p, 1 - (event.clientY - rect.top) / Math.max(1, rect.height)),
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
  const path = curvePoints(p, plot, view);
  return (
    <div
      className="automation-lane"
      aria-label={p.key + ' automation for ' + track.name}
      style={{ color: ink }}
      onPointerDown={begin}
    >
      <div
        className="automation-legend"
        data-multiple={!!others.length}
        style={{ left: offset + 5, width: Math.max(0, visible - 10) }}
      >
        <Reading parameter={p} points={points} />
        {others.length > 0 && (
          <div
            className="automation-colors"
            role="group"
            aria-label={'Other curves · ' + track.name}
            onPointerDown={(e) => e.stopPropagation()}
          >
            {others.map(({ parameter: q, color }) => (
              <button
                type="button"
                key={q.key}
                style={{ color }}
                title={q.group + ' · ' + q.label}
                aria-label={
                  'Edit ' + (q.group === 'Channel' ? '' : q.group + ' · ') + q.label + ' automation · ' + track.name
                }
                onClick={() => selectParameter(track.id, q.key)}
              >
                <i />
                <span>{q.label}</span>
              </button>
            ))}
          </div>
        )}
      </div>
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
          {others.map((other) => (
            <BackgroundCurve key={other.parameter.key} {...other} view={view} />
          ))}
          <path
            data-curve={p.key}
            data-current="true"
            d={path}
            vectorEffect="non-scaling-stroke"
            fill="none"
            stroke="currentColor"
            strokeWidth={2.3}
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
