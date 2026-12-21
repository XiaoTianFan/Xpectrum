import {
  memo,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
  type RefObject,
} from 'react';
import { ChevronRight, Ellipsis, ListMusic, Maximize2, MousePointer2, SlidersVertical, X } from 'lucide-react';
import {
  clipLength,
  clamp,
  editedSource,
  snapped,
  stripFor,
  timecode,
  trimClip,
  withPoint,
  type Automation,
  type Clip,
  type Library,
  type Project,
  type Track,
} from '../../lib/console/model';
import { change, commit, mix, session, setSession, updateClip, useConsole } from '../../lib/console/session';
import { recordingPhase, seek, useTransport, transport, recordingPeaks } from '../../lib/console/transport';
import { editOutput, showChooser, showSource } from '../../lib/console/actions';
import { openMedia, type Drop } from '../../lib/console/files';
import { useAppStore } from '../../store';
import { adjust, desk, focusClip, inspect, moveGroup, selectClip, selectedClips, useDesk } from './desk';
import { drag, useSize } from './Controls';
import { Waveform } from './Waveform';
import { Action } from './Toolbar';

type Viewport = {
  offset: number;
  visible: number;
  scale: number;
  rail: number;
  extent: number;
  scroller: RefObject<HTMLDivElement>;
};
const gesture = 'timeline';
const toTime = (e: { clientX: number }, view: Viewport) =>
  clamp(
    (e.clientX - view.scroller.current.getBoundingClientRect().left - view.rail + view.scroller.current.scrollLeft) /
      view.scale,
    0,
    view.extent,
  );
function tickSpacing(scale: number, grid: string, bpm: number, beats: number) {
  const seconds = [
    0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200,
    14400, 28800, 43200,
  ];
  if (grid === 'bars') {
    let unit = (beats * 60) / bpm;
    while (unit * scale < 52) unit *= 2;
    return unit;
  }
  return seconds.find((d) => d * scale >= (d < 1 ? 72 : 46)) ?? 86400;
}
const editBlocked = () => recordingPhase(transport().phase) || useAppStore.getState().isProcessing;

function TimeRuler({ view, step, p }: { view: Viewport; step: number; p: Project }) {
  const grid = useDesk((s) => s.grid);
  const range = p.range;
  const [dragging, setDrag] = useState(false);
  function begin(e: PointerEvent<HTMLDivElement>) {
    if (editBlocked() || e.button !== 0) return;
    const edge = (e.target as HTMLElement).dataset.edge;
    const origin = toTime(e, view);
    const start = snapped(origin, p, e.shiftKey);
    const x = e.clientX;
    const other = edge === 'start' ? range.end : edge === 'end' ? range.start : start;
    let moved = false;
    drag(
      e,
      (event) => {
        if (!moved && Math.abs(event.clientX - x) < 3) return;
        moved = true;
        setDrag(true);
        const t = snapped(toTime(event, view), p, event.shiftKey);
        const range = { start: Math.min(t, other), end: Math.max(t, other) };
        if (range.end - range.start >= 0.001) commit('Set time range', (s) => ({ ...s, range }), gesture);
      },
      () => {
        if (!moved) seek(start);
        setDrag(false);
      },
    );
  }
  const pointer = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const update = () => {
      if (pointer.current) pointer.current.style.transform = 'translateX(' + transport().seconds * view.scale + 'px)';
    };
    update();
    return useTransport.subscribe(update);
  }, [view.scale]);
  const ticks = [];
  for (
    let j = Math.max(0, Math.floor(view.offset / view.scale / step));
    j * step <= Math.min(view.extent, (view.offset + view.visible + 90) / view.scale);
    j++
  ) {
    const time = j * step;
    const label =
      grid === 'bars'
        ? String(Math.round((time * p.bpm) / (60 * p.beats)) + 1)
        : step < 1
          ? timecode(time, true).slice(0, step >= 0.1 ? -2 : step >= 0.01 ? -1 : undefined)
          : timecode(time);
    const right = (view.extent - time) * view.scale;
    const transform =
      j === 0 ? 'translateX(-2px)' : right < label.length * 3.7 ? 'translateX(calc(-100% + 5px))' : undefined;
    ticks.push(
      <span key={j} style={{ left: time * view.scale, transform }}>
        {label}
      </span>,
    );
  }
  return (
    <div
      className="time-ruler"
      onPointerDown={begin}
      aria-label="Timeline ruler"
      title="Click to seek · Drag a range to loop or punch in · Shift bypasses snap"
    >
      {ticks}
      <i className="head-pointer" ref={pointer} />
      {range && (
        <div
          className="range-bar"
          style={{ left: range.start * view.scale, width: (range.end - range.start) * view.scale }}
        >
          <i data-edge="start" />
          <i data-edge="end" />
          {dragging && <strong>{timecode(range.end - range.start, true)}</strong>}
        </div>
      )}
      {p.markers.map((m) => (
        <button
          className="time-marker"
          title={m.name}
          aria-label={'Marker ' + m.name}
          key={m.id}
          style={{ left: m.time * view.scale }}
          onPointerDown={(e) => {
            if (editBlocked()) return;
            const x = e.clientX;
            let moved = false;
            drag(
              e,
              (event) => {
                if (!moved && Math.abs(event.clientX - x) < 3) return;
                moved = true;
                const time = snapped(toTime(event, view), p, event.shiftKey);
                commit(
                  'Move marker',
                  (s) => ({
                    ...s,
                    markers: s.markers.map((a) => (a.id === m.id ? { ...a, time } : a)).sort((a, b) => a.time - b.time),
                  }),
                  gesture,
                );
              },
              () => {
                if (!moved) seek(m.time);
              },
            );
          }}
          onDoubleClick={() => adjust({ selectedMarker: m.id })}
        >
          {m.name}
        </button>
      ))}
    </div>
  );
}

function Playhead({ view }: { view: Viewport }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const draw = () => {
      const s = transport(),
        element = ref.current,
        container = view.scroller.current;
      if (!element || !container) return;
      const x = view.scale * s.seconds;
      element.style.transform = 'translate3d(' + x + 'px,0,0)';
      if (desk().follow && (s.phase === 'playing' || s.phase === 'recording')) {
        // onScroll maintains this value. Reading layout after moving the
        // ruler and playhead forces a style flush on every clock message.
        const delta = x - desk().offset;
        if (delta > view.visible - 5 || delta < 0) container.scrollLeft = Math.max(0, x - view.visible * 0.14);
      }
    };
    draw();
    return useTransport.subscribe(draw);
  }, [view.scale, view.rail, view.visible, view.scroller]);
  return <div ref={ref} className="console-playhead" style={{ left: view.rail }} />;
}

const AutomationLane = memo(function AutomationLane({
  track,
  kind,
  view,
}: {
  track: Track;
  kind: Automation;
  view: Viewport;
}) {
  const lib = useConsole((s) => s.library);
  const strip = stripFor(track, lib);
  const points = strip.curves[kind];
  const lo = kind === 'gain' ? -60 : -100,
    hi = kind === 'gain' ? 12 : 100;
  const top = (v: number) => clamp(((hi - v) / (hi - lo)) * 100, 0, 100);
  function begin(e: PointerEvent<HTMLDivElement>) {
    if (editBlocked() || e.button !== 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const hit = Number((e.target as HTMLElement).dataset.point ?? -1);
    const put = (event: { clientY: number; clientX: number; shiftKey: boolean }) => {
      const time = snapped(toTime(event, view), session().project, event.shiftKey);
      const v = clamp(hi - ((event.clientY - rect.top) / rect.height) * (hi - lo), lo, hi);
      const value = Math.round(v * (kind === 'gain' ? 10 : 1)) / (kind === 'gain' ? 10 : 1);
      const next = withPoint(points, { time, value }, hit);
      mix(track.id, { curves: { ...strip.curves, [kind]: next } }, gesture);
    };
    if (e.altKey && hit >= 0) {
      mix(track.id, { curves: { ...strip.curves, [kind]: points.filter((_, i) => i !== hit) } });
      return;
    }
    put(e);
    drag(e, put);
  }
  const w = view.extent * view.scale;
  const path = [
    '0,' + top(points[0]?.value ?? 0),
    ...points.map((p) => p.time * view.scale + ',' + top(p.value)),
    w + ',' + top(points.at(-1)?.value ?? 0),
  ].join(' ');
  return (
    <div className="automation-lane" aria-label={kind + ' automation for ' + track.name} onPointerDown={begin}>
      <span>{kind === 'gain' ? 'Gain · dB' : 'Pan'}</span>
      <svg viewBox={'0 0 ' + w + ' 100'} preserveAspectRatio="none">
        <polyline points={path} vectorEffect="non-scaling-stroke" />
      </svg>
      {points.map((p, i) => (
        <button
          key={i}
          data-point={i}
          aria-label={'Remove ' + kind + ' point ' + (i + 1)}
          title={timecode(p.time, true) + ' · ' + p.value + ' · Alt-click to remove'}
          style={{ left: p.time * view.scale, top: top(p.value) + '%' }}
          onClick={(e) => {
            if (!e.detail) mix(track.id, { curves: { ...strip.curves, [kind]: points.filter((_, j) => j !== i) } });
          }}
        />
      ))}
    </div>
  );
});

// Present overlapping takes on their own rows. A short crossfade can
// still share one row. The inspector can reach every clip even when a
// pathological stack exceeds the number of rows we can sensibly draw.
type Layers = { clips: { clip: Clip; row: number; end: number }[]; ends: number[] };
function clipRows(clips: Clip[], lib: Library) {
  const tracks = new Map<string, Layers>();
  let endTime = 0;
  for (const clip of [...clips].sort((a, b) => a.start - b.start)) {
    const group = tracks.get(clip.track) ?? { clips: [], ends: [] };
    const end = clip.start + clipLength(clip, lib);
    endTime = Math.max(endTime, end);
    let row = group.ends.findIndex((t) => t <= clip.start + Math.min(0.1, clip.fadeIn) + 1e-7);
    if (row < 0) row = Math.min(15, group.ends.length);
    group.clips.push({ clip, row, end });
    group.ends[row] = end;
    tracks.set(clip.track, group);
  }
  return { tracks, endTime };
}

function ClipBlock({
  clip,
  view,
  lib,
  color,
  selected,
  onDrag,
  row,
  rows,
}: {
  key?: string;
  clip: Clip;
  view: Viewport;
  lib: Library;
  color: string;
  selected: boolean;
  onDrag: (v: boolean) => void;
  row: number;
  rows: number;
}) {
  const lastTap = useRef<{ time: number; x: number; y: number }>(null);
  const length = clipLength(clip, lib);
  const source = lib.get(clip.source);
  if (!source) return null;
  const scale = view.scale,
    x = clip.start * scale,
    width = length * scale;
  const from = Math.max(0, Math.floor((view.offset - x) / 256) * 256),
    to = Math.min(width, Math.ceil((view.offset + view.visible - x) / 256) * 256);
  if (!selected && (to <= 0 || from >= Math.max(width, 1))) return null;
  function begin(e: PointerEvent<HTMLDivElement>) {
    if (editBlocked() || e.button !== 0) return;
    const edge = (e.target as HTMLElement).dataset.trim as 'left' | 'right' | undefined;
    const extend = e.metaKey || e.ctrlKey || desk().multiple;
    if (!edge && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      e.stopPropagation();
      selectClip(clip, true);
      return;
    }
    const toggling = !edge && extend && selected;
    if (!toggling) selectClip(clip, extend && !edge, !edge);
    const group = selectedClips();
    const scroller = view.scroller.current;
    const origin = e.clientX + scroller.scrollLeft;
    const y = e.clientY;
    let moving = false;
    drag(
      e,
      (event) => {
        const dx = event.clientX + scroller.scrollLeft - origin;
        if (!moving && Math.abs(dx) < 3 && Math.abs(event.clientY - y) < 5) return;
        if (!moving) {
          moving = true;
          onDrag(true);
        }
        const p = session().project;
        const bounds = scroller.getBoundingClientRect();
        if (event.clientX > bounds.right - 12) scroller.scrollLeft += 18;
        else if (event.clientX < bounds.left + view.rail + 10) scroller.scrollLeft -= 18;
        const time = snapped(clip.start + (edge === 'right' ? length : 0) + dx / scale, p, event.shiftKey);
        if (edge) updateClip(clip.id, trimClip(clip, lib, edge, time), gesture);
        else {
          const row = document
            .elementFromPoint(event.clientX, event.clientY)
            ?.closest<HTMLElement>('[data-audio-lane]');
          moveGroup(group, clip, time, row?.dataset.audioLane);
        }
      },
      (event) => {
        onDrag(false);
        if (moving || edge || event.type !== 'pointerup') {
          lastTap.current = null;
          return;
        }
        if (toggling) selectClip(clip, true);
        if (extend) return;
        if (group.length > 1) focusClip(clip);
        seek(toTime(event, view));
        // The scroll container owns capture so a drag can cross lanes.
        // Its native double click is not delivered to this clip.
        const prior = lastTap.current;
        const { timeStamp: time, clientX: x, clientY: y } = event;
        if (prior && time - prior.time < 410 && Math.hypot(x - prior.x, y - prior.y) < 12) {
          lastTap.current = null;
          focusClip(clip, true);
        } else lastTap.current = { time, x, y };
      },
      scroller,
    );
  }
  const vertical =
    rows > 1
      ? { top: 'calc(' + (row * 100) / rows + '% + 3px)', height: 'calc(' + 100 / rows + '% - 6px)', bottom: 'auto' }
      : {};
  return (
    <div
      className={'audio-clip' + (selected ? ' selected' : '') + (clip.muted ? ' muted' : '')}
      style={{ left: x, width: Math.max(width, 4), '--clip-color': color, ...vertical } as CSSProperties}
      role="button"
      tabIndex={0}
      aria-label={'Clip ' + source.name}
      aria-pressed={selected}
      title={source.name + ' · ' + timecode(clip.start, true) + ' · Double-click for clip settings'}
      onFocus={(e) => {
        if (e.target === e.currentTarget && !selected) focusClip(clip);
      }}
      onPointerDown={begin}
      onDoubleClick={() => focusClip(clip, true)}
      onContextMenu={(e) => {
        e.preventDefault();
        focusClip(clip, true);
      }}
    >
      {to > from && (
        <Waveform
          audio={source.buffer}
          offset={clip.offset}
          duration={length}
          from={from}
          to={to}
          scale={scale}
          color={color}
          gain={clip.gain}
          fadeIn={Math.min(length, clip.fadeIn)}
          fadeOut={Math.min(length, clip.fadeOut)}
        />
      )}
      {!!clip.fadeIn && <i className="fade-in" style={{ width: Math.min(length, clip.fadeIn) * scale }} />}
      {!!clip.fadeOut && <i className="fade-out" style={{ width: Math.min(length, clip.fadeOut) * scale }} />}
      {selected && width > 87 && (
        <button
          className="clip-options"
          aria-label="Clip settings"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => focusClip(clip, true)}
        >
          <Ellipsis size={16} />
        </button>
      )}
      {width > 16 && (
        <>
          <i className="trim-start" data-trim="left" />
          <i className="trim-end" data-trim="right" />
        </>
      )}
    </div>
  );
}

// Avoid mounting every hidden waveform while zoomed. Editing a mixer
// parameter never needs to reconcile the clip tree under each lane.
const LaneClips = memo(function LaneClips({
  layer,
  view,
  lib,
  color,
  active,
  onDrag,
}: {
  layer: Layers;
  view: Viewport;
  lib: Library;
  color: string;
  active: Set<string>;
  onDrag: (v: boolean) => void;
}) {
  const start = (view.offset - 256) / view.scale;
  const stop = (view.offset + view.visible + 256) / view.scale;
  const visible = [];
  for (const { clip, row, end } of layer.clips) {
    if (clip.start > stop) break;
    if (end < start) continue;
    visible.push(
      <ClipBlock
        key={clip.id}
        clip={clip}
        row={row}
        rows={layer.ends.length}
        lib={lib}
        color={color}
        view={view}
        selected={active.has(clip.id)}
        onDrag={onDrag}
      />,
    );
  }
  return visible;
});

export function MuteSolo({ track }: { track: Track }) {
  return (
    <div className="mute-solo">
      <button
        aria-label={'Mute ' + track.name}
        title="Mute"
        aria-pressed={track.mute}
        onClick={() => change(track.id, { mute: !track.mute }, 'Mute')}
      >
        M
      </button>
      {track.kind !== 'master' && (
        <button
          aria-label={'Solo ' + track.name}
          title="Solo · Shift for exclusive solo"
          aria-pressed={track.solo}
          onClick={(e) => {
            if (e.shiftKey)
              commit('Exclusive solo', (p) => ({
                ...p,
                tracks: p.tracks.map((t) => ({ ...t, solo: t.id === track.id })),
              }));
            else change(track.id, { solo: !track.solo }, 'Solo');
          }}
        >
          S
        </button>
      )}
    </div>
  );
}

function ArmButton({ t }: { t: Track }) {
  const locked = useTransport((s) => recordingPhase(s.phase));
  return (
    <button
      aria-label={'Arm ' + t.name}
      title="Arm for recording"
      disabled={locked}
      aria-pressed={t.armed}
      className="arm-track"
      onClick={() => change(t.id, { armed: !t.armed }, 'Arm input')}
    >
      <i />
    </button>
  );
}
const TrackHeader = memo(function TrackHeader({ t, index }: { t: Track; index: number }) {
  const selected = useConsole((s) => s.track === t.id);
  return (
    <div
      className={'track-head' + (selected ? ' focused' : '')}
      onClick={() => setSession({ track: t.id, selected: [] })}
    >
      <span>{index + 1}</span>
      <button
        className="track-name"
        title={t.name + ' · Open in Editor'}
        onClick={() => {
          if (t.kind !== 'audio') void editOutput(t.id);
          else {
            const s = session();
            const source =
              s.project.clips.find((c) => c.track === t.id && c.id === s.selected[0])?.source ??
              t.source ??
              s.project.clips.find((c) => c.track === t.id)?.source;
            if (source === undefined) inspect(t.id);
            else showSource(source);
          }
        }}
      >
        {t.name}
      </button>
      <div className="lane-controls">
        <MuteSolo track={t} />
        {t.kind === 'audio' && <ArmButton t={t} />}
        <Action small icon={Ellipsis} label={'Track settings · ' + t.name} run={() => inspect(t.id)} />
      </div>
    </div>
  );
});

function LiveClip({ view, lane = '' }: { view: Viewport; lane?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const recording = useTransport((s) => s.recording);
  const start = (recording?.origin ?? 0) * view.scale;
  const x = Math.max(0, view.offset - start);
  const available = Math.max(0, view.offset + view.visible - start - x);
  // Reveal a viewport-sized canvas as the recording grows. Reallocating
  // its bitmap on clock messages also forced synchronous layout for every
  // armed channel. Only the latest visible state needs painting.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !recording || !available) return;
    const box = el.parentElement;
    const ctx = el.getContext('2d');
    if (!ctx) return;
    const h = el.height;
    const peaks = recordingPeaks.get(lane);
    let visible = true,
      complete = false,
      frame = 0;
    const draw = () => {
      frame = 0;
      if (!visible || complete || !peaks?.length) return;
      const length = transport().captured * view.scale;
      const width = Math.min(available, length - x);
      if (!(width > 0)) return;
      box.style.width = width + 'px';
      box.style.visibility = 'visible';
      ctx.clearRect(0, 0, el.width, h);
      ctx.fillStyle = '#b71c23';
      peaks.visible(length / peaks.length, x, width, (px, size, value) => {
        const y = clamp(value * h * 0.96, 1, h);
        ctx.fillRect(px, (h - y) / 2, Math.max(1, size), y);
      });
      complete = width >= available;
    };
    const schedule = () => {
      if (!frame && visible && !complete) frame = requestAnimationFrame(draw);
    };
    box.style.visibility = 'hidden';
    const observer =
      typeof IntersectionObserver !== 'undefined'
        ? new IntersectionObserver(([entry]) => {
            visible = entry.isIntersecting;
            if (visible) schedule();
          })
        : null;
    observer?.observe(box.parentElement);
    const detach = useTransport.subscribe(schedule);
    schedule();
    return () => {
      detach();
      observer?.disconnect();
      if (frame) cancelAnimationFrame(frame);
    };
  }, [recording, available, x, view.scale, lane]);
  return available > 0 ? (
    <div className="live-clip" style={{ left: start + x }}>
      <canvas
        ref={ref}
        width={Math.ceil(available)}
        style={{ width: Math.ceil(available) }}
        height={64}
        aria-label="Recording in progress"
      />
    </div>
  ) : null;
}

export function Timeline() {
  const [scroller, { width, height }] = useSize<HTMLDivElement>();
  const [holding, hold] = useState<number | null>(null);
  const [drop, setDrop] = useState<Drop | null>(null);
  const project = useConsole((s) => s.project);
  const lib = useConsole((s) => s.library);
  const { tracks: layers, endTime } = useMemo(() => clipRows(project.clips, lib), [project.clips, lib]);
  const automation = useConsole((s) => s.automation);
  const selected = useConsole((s) => s.selected);
  const active = useMemo(() => new Set(selected), [selected]);
  const duration = useConsole((s) => s.duration);
  const { zoom, offset, grid, showOutputs, pane, follow } = useDesk();
  const recording = useTransport((s) => s.recording);
  const inProgress = useTransport((s) => (s.recording ? Math.max(1, Math.ceil(s.seconds / 20)) * 20 : 0));
  const rail = width < 540 ? 138 : width < 900 ? 172 : Math.min(230, Math.max(194, Math.round(width * 0.136) + 10));
  const visible = Math.max(1, width - rail - 12);
  // An edited master may be shorter than its original source material.
  // Keep those later clips accessible when the output source is switched.
  const extent = Math.max(
    duration || 30,
    endTime,
    project.range?.end ?? 0,
    project.markers.at(-1)?.time ?? 0,
    inProgress,
  );
  const scale = holding ?? Math.min((visible / extent) * zoom, Math.max(visible / extent, 6000000 / extent));
  const length = Math.max(visible, extent * scale);
  const view = useMemo(
    () => ({ offset, visible, scale, rail, extent, scroller }),
    [offset, visible, scale, rail, extent, scroller],
  );
  const onDrag = useCallback((dragging: boolean) => hold(dragging ? scale : null), [scale]);
  const step = tickSpacing(scale, grid, project.bpm, project.beats);
  const visibleTracks = project.tracks.filter((t) => t.kind === 'audio' || showOutputs || automation[t.id]);
  const lanes = visibleTracks.length + (recording?.targets.some((t) => !t.lane) ? 1 : 0);
  const rowHeight = clamp(
    Math.floor((height - (width <= 540 ? 39 : 44)) / Math.max(1, lanes)),
    width < 850 ? 56 : 51,
    84,
  );
  const prior = useRef({ offset, scale: 0, zoom });
  useLayoutEffect(() => {
    if (!recording || !height) return;
    const list = scroller.current;
    const row = list.querySelector<HTMLElement>('[data-recording=true]');
    if (!row) return;
    const area = list.getBoundingClientRect(),
      lane = row.getBoundingClientRect();
    const top = area.top + list.querySelector('.ruler-row').clientHeight;
    // Reveal the first armed lane once. Do not force the vertical scroll
    // while the musician is checking another track.
    if (lane.top < top || lane.height > area.bottom - top) list.scrollTop += lane.top - top;
    else if (lane.bottom > area.bottom) list.scrollTop += lane.bottom - area.bottom;
  }, [recording, height, scroller]);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || visible <= 1) return;
    const prev = prior.current;
    if (zoom !== prev.zoom || !prev.scale) {
      const seconds = transport().seconds,
        relative = seconds * prev.scale - prev.offset;
      const focus = relative >= 0 && relative <= visible ? relative : visible * 0.5;
      el.scrollLeft = zoom === 1 ? 0 : !prev.scale ? offset : seconds * scale - focus;
      if (offset !== el.scrollLeft) adjust({ offset: el.scrollLeft });
    }
    prior.current = { offset: el.scrollLeft, scale, zoom };
  }, [visible, zoom, scale, offset, scroller]);
  const vars = {
    '--rail': rail + 'px',
    '--row': rowHeight + 'px',
    '--step': step * scale + 'px',
    width: length + rail + 12,
  } as CSSProperties;
  return (
    <section
      ref={scroller}
      aria-label="Timeline"
      className="arrange-scroll"
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('Files') || editBlocked()) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
        const lane = (e.target as Element).closest<HTMLElement>('[data-audio-lane]')?.dataset.audioLane;
        setDrop({
          time: duration ? snapped(toTime(e, view), project, e.shiftKey) : 0,
          lane: e.dataTransfer.items.length === 1 ? lane : undefined,
        });
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setDrop(null);
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        e.stopPropagation();
        setDrop(null);
        if (!editBlocked()) void openMedia(Array.from(e.dataTransfer.files), undefined, drop);
      }}
      onScroll={(e) => {
        if (e.currentTarget.scrollLeft !== desk().offset) adjust({ offset: e.currentTarget.scrollLeft });
      }}
    >
      <div className={'arrange-content' + (rowHeight < 62 ? ' short-lanes' : '')} style={vars}>
        <div className="ruler-row">
          <div className="rail-tools">
            {project.range ? (
              <>
                <button className="range-edit" onClick={() => adjust({ loopDialog: true })} title="Edit time range">
                  {timecode(project.range.start)} – {timecode(project.range.end)}
                </button>
                <Action
                  small
                  label="Clear time range"
                  icon={X}
                  run={() => commit('Clear range', (p) => ({ ...p, range: null }))}
                />
              </>
            ) : (
              <>
                <button
                  onClick={() => adjust({ grid: grid === 'time' ? 'bars' : 'time' })}
                  className="rail-time"
                  title="Switch time and bar ruler"
                >
                  {grid === 'time' ? 'Time' : 'Bars'}
                </button>
                <Action
                  small
                  icon={MousePointer2}
                  label="Follow playhead"
                  active={follow}
                  run={() => adjust({ follow: !follow })}
                />
                <Action
                  small
                  icon={SlidersVertical}
                  label="Show output lanes"
                  active={showOutputs}
                  run={() => adjust({ showOutputs: !showOutputs })}
                />
              </>
            )}
            <Action
              small
              icon={Maximize2}
              label={pane === 'timeline' ? 'Show mixer' : 'Expand timeline'}
              run={() => adjust({ pane: pane === 'timeline' ? 'both' : 'timeline' })}
            />
          </div>
          <TimeRuler view={view} step={step} p={project} />
        </div>
        <div className="lane-backdrop" />
        {drop && (
          <div className="drop-point" style={{ left: rail + drop.time * scale }}>
            <span style={{ transform: drop.time * scale - offset > visible * 0.6 ? 'translateX(-100%)' : undefined }}>
              {project.tracks.find((t) => t.id === drop.lane)?.name ?? 'New tracks'} · {timecode(drop.time, true)}
            </span>
          </div>
        )}
        {visibleTracks.map((t, i) => {
          const layer = layers.get(t.id);
          const rows = layer?.ends.length ?? 1;
          const live = recording?.targets.some((v) => v.lane === t.id);
          const edited = editedSource(t, lib);
          return (
            <div
              key={t.id}
              data-recording={live}
              data-audio-lane={t.kind === 'audio' ? t.id : undefined}
              className="arrange-row"
              style={{ '--strip': t.color, height: Math.max(rowHeight, rows * 41) } as CSSProperties}
            >
              <TrackHeader t={t} index={i} />
              <div
                className="arrange-lane"
                data-drop={!!drop?.lane && drop.lane === t.id}
                onPointerDown={(e) => {
                  if (editBlocked() || e.button !== 0) return;
                  setSession({ selected: [], track: t.id });
                  seek(snapped(toTime(e, view), project, e.shiftKey));
                }}
              >
                {layer && (
                  <LaneClips layer={layer} lib={lib} color={t.color} view={view} active={active} onDrag={onDrag} />
                )}
                {t.kind !== 'audio' && !automation[t.id] && (
                  <button className="lane-label" onClick={() => inspect(t.id, 'Automation')}>
                    {edited ? 'Edited output' : 'Live ' + t.kind} · Automation <ChevronRight size={14} />
                  </button>
                )}
                {automation[t.id] && <AutomationLane track={t} kind={automation[t.id]} view={view} />}
                {live && <LiveClip view={view} lane={t.id} />}
              </div>
            </div>
          );
        })}
        {recording?.targets.some((t) => !t.lane) && (
          <div className="arrange-row" data-recording>
            <div className="track-head capture-name">{recording.targets[0].name}</div>
            <div className="arrange-lane">
              <LiveClip view={view} />
            </div>
          </div>
        )}
        {!lanes && (
          <div className="empty-arrangement">
            <ListMusic size={28} />
            <strong>Start a session</strong>
            <button className="desk-button desk-primary" onClick={(e) => showChooser(e.currentTarget)}>
              Open or record
            </button>
          </div>
        )}
        {project.range && (
          <div
            className="time-range"
            style={{
              left: rail + project.range.start * scale,
              width: (project.range.end - project.range.start) * scale,
            }}
          />
        )}
        {project.markers.map((m) => (
          <i key={m.id} className="marker-line" style={{ left: rail + m.time * scale }} />
        ))}
        <Playhead view={view} />
      </div>
    </section>
  );
}
