import type { RecordingTrace } from '../../lib/console/automationStroke';
import { usePendingLane } from './liveControls';
import { paintTrace, type Trace } from './laneTrace';
import { memo, useId, useLayoutEffect, useRef, useState, useMemo, type PointerEvent } from 'react';
import { clamp, stripFor, timecode, type Point, type Track } from '../../lib/console/model';
import {
  automationParameters,
  fraction,
  curveValue,
  activeParameter,
  parameterLabel,
  type AutomationParameter,
} from '../../lib/console/automation';
import { ArrowDown, ArrowUp, MoveVertical, Trash2, X } from 'lucide-react';
import { selectedSpan } from '../../lib/console/curveSelection';
import { firstPoint, visibleCurve } from '../../lib/console/curveEdit';
import { useShallow } from 'zustand/react/shallow';
import { recorder, setSession, useConsole } from '../../lib/console/session';
import { transport, useTransport } from '../../lib/console/transport';
import { adjust, inspect } from './desk';
import { focusPoints, pointAction, writePoints } from './automationEdit';
import { automationGesture } from './automationGesture';
import { tapAfterDrag, useSize } from './Controls';
import { DrawingTools } from './TimelineTools';
import type { Viewport } from './timelineGestures';

function selectParameter(id: string, key: string) {
  setSession((s) => ({ track: id, pointSelection: undefined, automation: { ...s.automation, [id]: key } }));
  adjust({ regionTool: false });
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
  // Keep fractional pixels without feeding the SVG parser 17 digits for
  // every coordinate. Only display positions are rounded.
  const y = (value: number) => Math.round((1 - fraction(p, value)) * 10000) / 100;
  let last = plot[0]?.value ?? p.value;
  const path = ['M -16 ' + y(last)];
  for (const point of plot) {
    const left = Math.round((point.time * view.scale - view.offset) * 16) / 16;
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
    a.parameter.key === b.parameter.key &&
    a.parameter.min === b.parameter.min &&
    a.parameter.max === b.parameter.max,
);

// Move two clip boundaries with the audio clock. Long holds update just
// the boundary, without redrawing a dense original path or creating points.
const RecordingCurve = memo(function RecordingCurve({
  trace,
  parameter,
  view,
  color,
  index,
  current = false,
  rasterBase = false,
}: Pick<BackgroundProps, 'parameter' | 'view' | 'color' | 'index'> & {
  trace: RecordingTrace;
  current?: boolean;
  rasterBase?: boolean;
}) {
  const uid = useId();
  const left = useRef<SVGRectElement>(null);
  const right = useRef<SVGRectElement>(null);
  const { offset, visible, scale } = view;
  const start = clamp(trace.start * scale - offset, -16, visible + 16);
  const last = trace.tip.time;
  useLayoutEffect(() => {
    let prior = -Infinity;
    const update = () => {
      const end = clamp(Math.max(last, transport().seconds) * scale - offset, start, visible + 16);
      if (end === prior) return;
      prior = end;
      left.current.setAttribute('width', String(end - start));
      right.current?.setAttribute('x', String(end));
    };
    update();
    return useTransport.subscribe(update);
  }, [last, offset, scale, start, visible, rasterBase]);
  const plot = trace.plot((offset - 16) / scale, (offset + visible + 16) / scale, scale);
  return (
    <g>
      <defs>
        {!rasterBase && (
          <clipPath id={uid + 'base'}>
            <rect x={-16} y={-8} width={start + 16} height={116} />
            <rect ref={right} y={-8} width={visible + 32} height={116} />
          </clipPath>
        )}
        <clipPath id={uid + 'pass'}>
          <rect ref={left} x={start} y={-8} height={116} />
        </clipPath>
      </defs>
      {!rasterBase && (
        <g clipPath={'url(#' + uid + 'base)'}>
          <BackgroundCurve parameter={parameter} points={trace.original} view={view} color={color} index={index} />
        </g>
      )}
      <path
        clipPath={'url(#' + uid + 'pass)'}
        data-recording={parameter.key}
        data-current={current}
        data-curve={parameter.key}
        d={curvePoints(parameter, plot, view)}
        stroke={current ? '#b71d36' : color}
        fill="none"
        strokeWidth={current ? 2.6 : 1.9}
        vectorEffect="non-scaling-stroke"
      />
    </g>
  );
});

// Only a send destination's name affects another track's list. Moving a
// fader or drawing a point shouldn't rebuild every open lane and picker.
function useParameters(track: Track) {
  const lib = useConsole((s) => s.library);
  const names = useConsole(
    useShallow((s) => track.sends.map((send) => s.project.tracks.find((t) => t.id === send.to)?.name)),
  );
  const strip = stripFor(track, lib);
  // Building hundreds of sampler options or reconciling a large select
  // on each pointer event would stall the gesture. Only lane membership
  // and base controls affect its contents, never the individual points.
  const active = Object.keys(strip.curves)
    .filter((k) => strip.curves[k]?.length)
    .join('|');
  const off = strip.bypassed ? Object.keys(strip.bypassed).join('|') : '';
  const params = useMemo(
    () =>
      automationParameters(
        track,
        strip,
        track.sends.map(({ to }, i) => ({ id: to, name: names[i] })),
      ),
    [
      track.id,
      track.mute,
      track.solo,
      track.kind,
      track.sends,
      track.midiDevices,
      track.instrument?.patch,
      track.instrument?.sampler,
      track.instrument?.sample,
      strip === track.mix,
      strip.fx,
      strip.invert,
      active,
      off,
      names,
    ],
  );
  return { params, strip };
}

export function ParameterPicker({ track }: { track: Track }) {
  const lane = useConsole((s) => s.automation[track.id]);
  const { strip, params: list } = useParameters(track);
  const selected = activeParameter(list, lane, strip.curves);
  const options = useMemo(() => {
    const groups = new Map<string, AutomationParameter[]>();
    for (const p of list) {
      if (!groups.has(p.group)) groups.set(p.group, []);
      groups.get(p.group).push(p);
    }
    return Array.from(groups, ([group, params]) => (
      <optgroup key={group} label={group}>
        {params.map((p) => (
          <option key={p.key} value={p.key}>
            {strip.curves[p.key]?.length ? '● ' : strip.bypassed?.[p.key]?.length ? '○ ' : ''}
            {p.label}
          </option>
        ))}
      </optgroup>
    ));
  }, [list]);
  return (
    <div className="lane-parameter" data-lane-track={track.id} onClick={(e) => e.stopPropagation()}>
      <select
        data-lane-key={selected.key}
        value={selected.key}
        aria-label={'Automation parameter · ' + track.name}
        title={selected.group + ' · ' + selected.label}
        onChange={(e) => selectParameter(track.id, e.target.value)}
      >
        {options}
      </select>
      <DrawingTools track={track} automation />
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
      const label = parameterLabel(p, curveValue(p, points, transport().seconds));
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

const Handle = memo(function Handle({
  index,
  point,
  parameter: p,
  track,
  active,
  scale,
  offset,
}: {
  index: number;
  point: Point;
  parameter: AutomationParameter;
  track: string;
  active: boolean;
  scale: number;
  offset: number;
}) {
  const select = () => focusPoints({ track, key: p.key, start: point.time, end: point.time });
  return (
    <button
      data-point={index}
      aria-label={'Select ' + p.key + ' point ' + (index + 1)}
      aria-pressed={active}
      title={timecode(point.time, true) + ' · ' + parameterLabel(p, point.value) + ' · Alt-click to remove'}
      style={{ left: point.time * scale - offset, top: (1 - fraction(p, point.value)) * 100 + '%' }}
      onClick={(e) => {
        if (!e.detail) select();
      }}
      onKeyDown={(e) => {
        if (e.altKey || e.ctrlKey || e.metaKey) return;
        if (!['Backspace', 'Delete', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return;
        e.preventDefault();
        e.stopPropagation();
        if (!active) select();
        if (e.key === 'Delete' || e.key === 'Backspace') pointAction('delete');
        else
          pointAction(
            e.key.toLowerCase() as 'arrowup' | 'arrowdown' | 'arrowleft' | 'arrowright',
            e.shiftKey,
            1 / scale,
          );
      }}
    />
  );
});

// Keep ordinary paths (including dashed background curves) as SVG. A
// continuously edited overview can have thousands of visible vertices.
// Send those coordinates straight to a single bounded canvas rather
// than formatting/parsing a long replacement SVG attribute every frame.
function ActiveTrace({
  parameter: p,
  plot,
  view,
  color,
  fallback,
  start,
  tip,
}: Pick<BackgroundProps, 'parameter' | 'view' | 'color'> & {
  plot: Point[];
  fallback: (on: boolean) => void;
  start?: number;
  tip?: number;
}) {
  const [ref, { height }] = useSize<HTMLCanvasElement>();
  const width = Math.round(view.visible);
  const prior = useRef<Trace>(undefined);
  // A dense saved curve can contain thousands of segments. Keep its
  // pixels during a ride and reveal only the unplayed section and the
  // lead-in. Moving the boundary never parses or strokes that path again.
  useLayoutEffect(() => {
    const node = ref.current;
    if (start === undefined) {
      node.style.clipPath = '';
      return;
    }
    const { scale, offset, visible } = view;
    const left = clamp(start * scale - offset, 0, visible);
    let last = -Infinity;
    const update = () => {
      const right = clamp(Math.max(tip, transport().seconds) * scale - offset, left, visible);
      if (last === right) return;
      last = right;
      const a = left + 'px';
      const b = right + 'px';
      node.style.clipPath =
        'polygon(0 0,' + a + ' 0,' + a + ' 100%,' + b + ' 100%,' + b + ' 0,100% 0,100% 100%,0 100%)';
    };
    update();
    return useTransport.subscribe(update);
  }, [view, start, tip]);
  useLayoutEffect(() => {
    // Mobile browsers can evict canvases under memory pressure. The SVG
    // renderer uses exactly the same points, including the selection.
    const node = ref.current;
    const lost = () => fallback(true);
    node.addEventListener('contextlost', lost);
    return () => node.removeEventListener('contextlost', lost);
  }, [fallback]);
  useLayoutEffect(() => {
    if (!width || height <= 4) return;
    const node = ref.current;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.round(width * dpr),
      h = Math.round(height * dpr);
    if (node.width !== w) node.width = w;
    if (node.height !== h) node.height = h;
    const g = node.getContext('2d');
    if (!g || g.isContextLost?.()) {
      fallback(true);
      return;
    }
    const trace = { plot, parameter: p, scale: view.scale, offset: view.offset, width, height, color, dpr };
    paintTrace(g, trace, prior.current);
    prior.current = trace;
  }, [p, plot, view, color, width, height, fallback]);
  return <canvas aria-hidden="true" data-curve={p.key} data-current="true" ref={ref} />;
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
  const pending = usePendingLane(track.id, p.key);
  const live = recorder.trace(track.id, p.key);
  const ink = live ? '#b71d36' : curveColor(activeIndex < 0 ? keys.length : activeIndex, true);
  const indices = new Map(keys.map((k, i) => [k, i]));
  const others = params.flatMap((q) => {
    const data = strip.curves[q.key];
    if (q === p || !data?.length) return [];
    const trace = recorder.trace(track.id, q.key);
    const index = indices.get(q.key);
    return [{ parameter: q, points: data, trace, color: curveColor(index, false), index }];
  });
  const held = strip.bypassed?.[p.key];
  const points = held ?? strip.curves[p.key] ?? [];
  const { offset, visible, scale } = view;
  const bubble = useRef<HTMLOutputElement>(null);
  const scroll = useRef(offset);
  useLayoutEffect(() => {
    scroll.current = offset;
  }, [offset]);
  const y = (v: number) => 100 - fraction(p, v) * 100;
  const x = (time: number) => time * scale - offset;
  const selected = useConsole((s) =>
    !pending && s.pointSelection?.track === track.id && s.pointSelection.key === p.key ? s.pointSelection : undefined,
  );
  const selection = selected && selectedSpan(points, selected);
  const inRange = (i: number) => !!selection && i >= selection.first && i < selection.end;
  // A draft gesture updates the project for audio once per animation
  // frame. Re-rendering the whole lane again for its floating readout
  // doubles reconciliation and makes the handle lag behind the pointer.
  const setDragging = (point?: Point) => {
    const node = bubble.current;
    if (!node) return;
    node.hidden = !point;
    if (!point) return;
    const label = timecode(point.time, true) + ' · ' + parameterLabel(p, point.value);
    if (node.textContent !== label) node.textContent = label;
    const left = view.scroller.current.scrollLeft - scroll.current;
    node.style.left =
      clamp(point.time * scale - scroll.current, left + 68, left + (view.screen ?? visible) - 68) + 'px';
  };
  const begin = (e: PointerEvent<HTMLElement>) =>
    pending ? e.stopPropagation() : !held && automationGesture(e, track.id, p, points, handles, view, setDragging);
  const { plot, handles } = visibleCurve(
    points,
    (offset - 16) / scale,
    (offset + visible + 16) / scale,
    scale,
    !pending,
  );
  // A keyboard or range selection may contain a point skipped at this
  // zoom. Keep both ends operable, even when thousands share the viewport.
  if (selection?.count)
    for (const i of [selection.first, selection.end - 1]) {
      const point = points[i];
      if (x(point.time) < -10 || x(point.time) >= visible + 10) continue;
      if (!handles.includes(i)) handles.push(i);
      const at = firstPoint(plot, point.time);
      if (plot[at] !== point) plot.splice(at, 0, point);
    }
  const [vectorOnly, fallback] = useState(false);
  const original = live?.original;
  const savedPlot = useMemo(
    () =>
      original?.length >= 384
        ? visibleCurve(original, (offset - 16) / scale, (offset + visible + 16) / scale, scale, false).plot
        : undefined,
    [original, offset, visible, scale],
  );
  const raster = live ? savedPlot : plot;
  const dense = !vectorOnly && !held && raster?.length >= 384;
  const left = selected ? x(selected.start) : 0;
  const right = selected ? x(selected.end) : 0;
  const rangeLeft = Math.max(-10, Math.min(left, (left + right) / 2 - 8));
  const rangeRight = Math.min(visible + 10, Math.max(right, (left + right) / 2 + 8));
  return (
    <div
      className="automation-lane"
      aria-label={p.key + ' automation for ' + track.name}
      style={{ color: held ? '#736d67' : ink }}
      data-bypassed={!!held}
      data-writing={!!live}
      onPointerDown={begin}
    >
      <div
        className="automation-legend"
        data-multiple={!!others.length}
        style={{ width: Math.max(0, (view.screen ?? visible) - 10) }}
      >
        {selection && (
          <div
            className="point-actions"
            role="group"
            aria-label="Automation selection"
            onPointerDown={(e) => e.stopPropagation()}
          >
            <button
              className="point-grip"
              data-move-points=""
              disabled={!selection.count}
              onPointerDown={begin}
              title="Drag up or down · Shift for fine control"
              aria-label={
                selection.count === 1
                  ? 'Move selected point vertically'
                  : 'Move ' + selection.count + ' selected points vertically'
              }
            >
              <MoveVertical size={13} />
              {selection.count}
            </button>
            <button
              onTouchStart={tapAfterDrag}
              disabled={!selection.count}
              aria-label="Raise selected points"
              title="Raise · ↑"
              onClick={(e) => pointAction('arrowup', e.shiftKey)}
            >
              <ArrowUp size={15} />
            </button>
            <button
              onTouchStart={tapAfterDrag}
              disabled={!selection.count}
              aria-label="Lower selected points"
              title="Lower · ↓"
              onClick={(e) => pointAction('arrowdown', e.shiftKey)}
            >
              <ArrowDown size={15} />
            </button>
            <button
              onTouchStart={tapAfterDrag}
              disabled={!selection.count}
              aria-label="Delete selected points"
              title="Delete selected points"
              onClick={() => pointAction('delete')}
            >
              <Trash2 size={14} />
            </button>
            <button
              onTouchStart={tapAfterDrag}
              aria-label="Clear point selection"
              title="Deselect · Esc"
              onClick={() => setSession({ pointSelection: undefined })}
            >
              <X size={16} />
            </button>
          </div>
        )}
        {held && (
          <button
            className="resume-curve"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => writePoints(track.id, p.key, held)}
          >
            Resume automation
          </button>
        )}
        <Reading parameter={p} points={live ? strip.curves[p.key] : held ? [] : points} />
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
      {selected && rangeRight > rangeLeft && (
        <div
          className="point-band"
          style={{ left: offset + rangeLeft, width: rangeRight - rangeLeft }}
          title={selection.count ? 'Drag vertically to adjust the selection' : 'No points in this range'}
        />
      )}
      <div
        className="automation-plot"
        data-dense={!!live || handles.length > visible / 18}
        style={{ left: offset, width: view.screen ?? visible }}
      >
        <div style={{ position: 'absolute', insetBlock: 0, left: 0, width: visible }}>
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
            {others.map((other) =>
              other.trace ? (
                <RecordingCurve key={other.parameter.key} {...other} view={view} />
              ) : (
                <BackgroundCurve key={other.parameter.key} {...other} view={view} />
              ),
            )}
            {live ? (
              <RecordingCurve
                current
                rasterBase={dense}
                index={activeIndex}
                color={curveColor(activeIndex, true)}
                parameter={p}
                trace={live}
                view={view}
              />
            ) : (
              !dense && (
                <path
                  data-curve={p.key}
                  data-current="true"
                  strokeDasharray={held ? '5 4' : undefined}
                  d={curvePoints(p, plot, view)}
                  vectorEffect="non-scaling-stroke"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={2.3}
                />
              )
            )}
          </svg>
          {dense && (
            <ActiveTrace
              parameter={p}
              plot={raster}
              view={view}
              color={curveColor(activeIndex, true)}
              fallback={fallback}
              start={live?.start}
              tip={live?.tip.time}
            />
          )}
          {!held &&
            !pending &&
            handles.map((i) => (
              <Handle
                key={i}
                index={i}
                point={points[i]}
                parameter={p}
                track={track.id}
                active={inRange(i)}
                scale={scale}
                offset={offset}
              />
            ))}
          <output ref={bubble} hidden />
        </div>
      </div>
    </div>
  );
});
