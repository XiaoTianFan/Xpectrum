import { FolderTrack, folderHeight } from './FolderTrack';
import { arrangementRows } from '../../lib/console/folders';
import { parentOf } from '../../lib/console/folderOrder';
import { TempoTrack, tempoHeight } from './TempoTrack';
import { beatLines } from '../../lib/console/tempo';
import { ride, useRide, useMonitor } from './liveControls';
import { AutomationModeControl } from './AutomationModeControl';
import { monitorTrack } from '../../lib/console/automationRecorder';
import { RowEdge, orderKey, orderPointer } from './TrackLayout';
import { displayedTracks, rowPixels } from '../../lib/console/trackLayout';
import { StretchLane, StretchToolbar } from './StretchLane';
import {
  memo,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
} from 'react';
import {
  ChevronDown,
  ChevronRight,
  Ellipsis,
  FolderOpen,
  ListMusic,
  Maximize2,
  MousePointer2,
  SlidersVertical,
  X,
} from 'lucide-react';
import {
  clipLength,
  clamp,
  editedSource,
  stripFor,
  snapped,
  timecode,
  trimClip,
  type Clip,
  type Library,
  type Project,
  type Track,
} from '../../lib/console/model';
import {
  change,
  commit,
  session,
  setSession,
  updateClip,
  useConsole,
  trackView,
  type TrackView,
} from '../../lib/console/session';
import { recordingPhase, seek, useTransport, transport, recordingPeaks } from '../../lib/console/transport';
import { editOutput, showChooser, showSource } from '../../lib/console/actions';
import { openMedia, type Drop } from '../../lib/console/files';
import { adjust, desk, focusClip, inspect, moveGroup, selectClip, selectedClips, useDesk } from './desk';
import { drag, useSize } from './Controls';
import { ClipOverview, Waveform, type OverviewCut } from './Waveform';
import { paintTiles, paintWindow, scrollBucket } from '../../lib/console/paintWindow';
import { Action } from './Toolbar';

import { useTimelineGestures, timelineHeld, toTime, editBlocked, type Viewport } from './timelineGestures';
import { AutomationLane, ParameterPicker } from './AutomationLane';
import { ArrangeBadge, TrackViews, DrawingTools, type LaneSize } from './TimelineTools';
import { AddTracks } from './AddTracks';
import { RailDivider, railLimits } from './RailDivider';
import { VideoRow } from './VideoLanes';
import { MidiLane } from './PianoRoll';
import { automate, showPiano } from './desk';
import { useMixerTime } from './mixerClock';
import { useShallow } from 'zustand/react/shallow';
import { toggleAt } from '../../lib/console/curveEdit';
const gesture = 'timeline';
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

const TimeRuler = memo(function TimeRuler({
  view,
  step,
  bars,
}: {
  view: Viewport;
  step: number;
  bars?: ReturnType<typeof beatLines>;
}) {
  const p = useConsole(
    useShallow(({ project: { bpm, beats, tempo, snap, range, markers } }) => ({
      bpm,
      beats,
      tempo,
      snap,
      range,
      markers,
    })),
  );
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
      (event) => {
        if (!moved && event.type === 'pointerup') seek(start);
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
    let j = bars ? 0 : Math.max(0, Math.floor(view.offset / view.scale / step));
    bars ? j < bars.length : j * step <= Math.min(view.extent, (view.offset + view.visible + 90) / view.scale);
    j++
  ) {
    const time = bars ? bars[j].time : j * step;
    const label =
      grid === 'bars'
        ? String(bars ? bars[j].beat / p.beats + 1 : Math.round((time * p.bpm) / (60 * p.beats)) + 1)
        : step < 1
          ? timecode(time, true).slice(0, step >= 0.1 ? -2 : step >= 0.01 ? -1 : undefined)
          : timecode(time);
    const right = (view.extent - time) * view.scale;
    const transform =
      time === 0 ? 'translateX(3px)' : right < label.length * 3.7 ? 'translateX(calc(-100% + 5px))' : undefined;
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
      {bars?.map(({ beat, time }) => <i key={beat} className="tempo-grid" style={{ left: time * view.scale }} />)}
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
      {p.markers.map((m, i) => {
        // Leave a gap between adjacent flags. A numbered movement can
        // keep its short prefix even when the whole piece fits a phone.
        const room = ((p.markers[i + 1]?.time ?? view.extent) - m.time) * view.scale - 3;
        const prefix = room < 58 && m.name.match(/^(.{1,4}) · /)?.[1];
        return (
          <button
            className="time-marker"
            title={m.name}
            aria-label={'Marker ' + m.name}
            key={m.id}
            style={{ left: m.time * view.scale, maxWidth: clamp(room, 12, 120) }}
            data-short={room < 58}
            onClick={(e) => {
              if (e.detail === 0 && !editBlocked()) seek(m.time);
            }}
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
                      markers: s.markers
                        .map((a) => (a.id === m.id ? { ...a, time } : a))
                        .sort((a, b) => a.time - b.time),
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
            {prefix || m.name}
          </button>
        );
      })}
    </div>
  );
});

const Playhead = memo(function Playhead({ view }: { view: Viewport }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const draw = () => {
      const s = transport(),
        element = ref.current,
        container = view.scroller.current;
      if (!element || !container) return;
      const x = view.scale * s.seconds;
      element.style.transform = 'translate3d(' + x + 'px,0,0)';
      if (desk().follow && !timelineHeld(container) && (s.phase === 'playing' || s.phase === 'recording')) {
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
});

// Present overlapping takes on their own rows. A short crossfade can
// still share one row. The inspector can reach every clip even when a
// pathological stack exceeds the number of rows we can sensibly draw.
type Layers = { clips: { clip: Clip; row: number; end: number; latest: number }[]; ends: number[] };
function clipRows(clips: Clip[], lib: Library) {
  const tracks = new Map<string, Layers>();
  let endTime = 0;
  for (const clip of [...clips].sort((a, b) => a.start - b.start)) {
    const group = tracks.get(clip.track) ?? { clips: [], ends: [] };
    const end = clip.start + clipLength(clip, lib);
    endTime = Math.max(endTime, end);
    let row = group.ends.findIndex((t) => t <= clip.start + Math.min(0.1, clip.fadeIn) + 1e-7);
    if (row < 0) row = Math.min(15, group.ends.length);
    group.clips.push({ clip, row, end, latest: Math.max(end, group.clips.at(-1)?.latest ?? 0) });
    group.ends[row] = end;
    tracks.set(clip.track, group);
  }
  return { tracks, endTime };
}

const ClipBlock = memo(function ClipBlock({
  overview,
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
  overview?: 'compact' | 'shared';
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
  const from = Math.max(0, view.offset - x),
    to = Math.min(width, view.offset + view.visible - x);
  if (!selected && (to <= 0 || from >= Math.max(width, 1))) return null;
  function begin(e: PointerEvent<HTMLDivElement>) {
    if (editBlocked() || e.button !== 0) return;
    setSession({ region: undefined });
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
        if (
          !moving &&
          (event.pointerType === 'touch'
            ? Math.hypot(dx, event.clientY - y) <= 6
            : Math.abs(dx) < 3 && Math.abs(event.clientY - y) < 5)
        )
          return;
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
      data-clip-id={clip.id}
      className={
        'audio-clip' +
        (overview ? ' ' + overview + '-clip' : '') +
        (selected ? ' selected' : '') +
        (clip.muted ? ' muted' : '')
      }
      style={
        {
          left: x,
          width: Math.max(width, overview === 'compact' ? 1 : 4),
          '--clip-color': color,
          ...vertical,
        } as CSSProperties
      }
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
      {!overview && to > from && (
        <Waveform
          audio={source.buffer}
          warp={clip.warp}
          offset={clip.offset}
          duration={length}
          from={from}
          to={to}
          scale={scale}
          color={color}
          gain={clip.gain}
          fadeInPhase={clip.fadeInPhase}
          fadeOutPhase={clip.fadeOutPhase}
          fadeIn={Math.min(length, clip.fadeIn)}
          fadeOut={Math.min(length, clip.fadeOut)}
        />
      )}
      {overview !== 'compact' && !!clip.fadeIn && (
        <i className="fade-in" style={{ width: Math.min(length, clip.fadeIn) * scale }} />
      )}
      {overview !== 'compact' && !!clip.fadeOut && (
        <i className="fade-out" style={{ width: Math.min(length, clip.fadeOut) * scale }} />
      )}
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
});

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
  const tiles = paintTiles(view.offset, view.offset + view.visible, view.extent * view.scale);
  const start = ((tiles[0]?.left ?? view.offset) - 5) / view.scale;
  const stop = (tiles.length ? tiles.at(-1).left + tiles.at(-1).width : view.offset + view.visible) / view.scale;
  const visible = [];
  const cuts: OverviewCut[] = [];
  // Prefix maxima keep long overlapping takes visible without linearly
  // walking every cut before the viewport at high horizontal zoom.
  let low = 0,
    high = layer.clips.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (layer.clips[mid].latest < start) low = mid + 1;
    else high = mid;
  }
  for (let i = low; i < layer.clips.length; i++) {
    const { clip, row, end } = layer.clips[i];
    if (clip.start > stop) break;
    if (end < start) continue;
    const pixels = (end - clip.start) * view.scale;
    const selected = active.has(clip.id);
    const compact = layer.clips.length > 48 && (active.size > 20 || !selected) && pixels <= 16;
    // In a whole-song view even a modest number of clips can each
    // promote a canvas, two fades and their overlaps into GPU layers.
    // Share the static peaks but keep the clip borders, fades, trim
    // handles and focus targets. Selecting or zooming restores detail.
    const shared = layer.clips.length >= 8 && view.scale <= 12 && pixels <= 72 && !selected && !clip.muted;
    if (compact) cuts.push(layer.clips[i]);
    else if (shared) cuts.push({ clip, row, end, framed: true });
    visible.push(
      <ClipBlock
        key={'clip:' + clip.id}
        overview={compact ? 'compact' : shared ? 'shared' : undefined}
        clip={clip}
        row={row}
        rows={layer.ends.length}
        lib={lib}
        color={color}
        view={view}
        selected={selected}
        onDrag={onDrag}
      />,
    );
  }
  if (cuts.length) {
    for (const { left, width } of tiles.reverse()) {
      const intersecting = cuts.filter(
        ({ clip, end }) => clip.start * view.scale < left + width && end * view.scale + 5 > left,
      );
      if (intersecting.length)
        visible.unshift(
          <ClipOverview
            key={'overview:' + left}
            cuts={intersecting}
            lib={lib}
            rows={layer.ends.length}
            color={color}
            scale={view.scale}
            left={left}
            width={width}
          />,
        );
    }
  }
  return visible;
});

export function MuteSolo({ track }: { track: Track }) {
  const library = useConsole((s) => s.library);
  const mute = useConsole((s) => stripFor(monitorTrack(s, track.id) ?? track, library).curves.mute);
  const solo = useConsole((s) => stripFor(monitorTrack(s, track.id) ?? track, library).curves.solo);
  const curves = { mute, solo };
  const ref = useRef<HTMLDivElement>(null);
  const writing = useRide(track.id);
  const time = useMixerTime(curves.mute?.length > 1 || curves.solo?.length > 1, ref);
  const active = (key: 'mute' | 'solo') => (curves[key]?.length ? toggleAt(curves[key], time, 0) === 1 : track[key]);
  return (
    <div ref={ref} className="mute-solo" data-lane-track={track.id}>
      <button
        aria-label={'Mute ' + track.name}
        title={!writing && curves.mute?.length ? 'Edit mute automation' : 'Mute'}
        data-lane-key="mute"
        data-automated={!!curves.mute?.length}
        aria-pressed={active('mute')}
        onClick={() => {
          if (ride(track.id, { mute: +!active('mute') })) return;
          if (curves.mute?.length) automate(track.id, 'mute');
          else change(track.id, { mute: !track.mute }, 'Mute');
        }}
      >
        M
      </button>
      {track.kind !== 'master' && (
        <button
          aria-label={'Solo ' + track.name}
          title={!writing && curves.solo?.length ? 'Edit solo automation' : 'Solo · Shift for exclusive solo'}
          data-lane-key="solo"
          data-automated={!!curves.solo?.length}
          aria-pressed={active('solo')}
          onClick={(e) => {
            if (ride(track.id, { solo: +!active('solo') })) return;
            if (curves.solo?.length) return automate(track.id, 'solo');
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
const TrackHeader = memo(function TrackHeader({
  t,
  index,
  visible,
  narrow,
  mode,
  target,
  base,
  size,
  min,
}: {
  t: Track;
  base: number;
  min: number;
  size: number;
  index: number;
  visible: boolean;
  narrow: boolean;
  mode: TrackView;
  target?: Clip;
}) {
  const selected = useConsole((s) => s.track === t.id);
  return (
    <div
      className={'track-head' + (selected ? ' focused' : '')}
      onPointerDown={(e) => orderPointer(e, t.id, t.name, 'tracks')}
      onKeyDown={(e) => {
        if ((e.target as Element).matches('.track-name,.arrange-badge')) orderKey(e, t.id, 'tracks');
      }}
      onClick={(e) => {
        if (!(e.target as Element).closest('button,select,dialog')) setSession({ track: t.id, selected: [] });
      }}
    >
      {visible && <RowEdge id={t.id} size={size} min={min} base={base} name={t.name} />}
      {narrow && visible ? <ArrangeBadge track={t} index={index} mode={mode} /> : <span>{index + 1}</span>}
      <button
        className="track-name"
        aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
        title={
          t.name + (t.instrument ? ' · Open piano roll' : ' · Open in Editor') + ' · Drag to reorder or use Alt + ↑ / ↓'
        }
        onClick={() => {
          if (t.instrument) showPiano(t.id);
          else if (t.kind !== 'audio') void editOutput(t.id);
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
      {visible && (
        <>
          <AutomationModeControl id={t.id} name={t.name} />
          <Action small icon={Ellipsis} label={'Track settings · ' + t.name} run={() => inspect(t.id)} />
          <div className="lane-controls">
            <MuteSolo track={t} />
            {t.kind === 'audio' && <ArmButton t={t} />}
            <TrackViews track={t} mode={mode} narrow={narrow} />
          </div>
          {mode === 'automation' && <ParameterPicker track={t} />}
          {mode === 'stretch' && (
            <div className="lane-timing">
              <StretchToolbar channel={t} clipTarget={target} draw={<DrawingTools track={t} />} />
            </div>
          )}
        </>
      )}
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
      if (!visible || complete || !peaks?.[0]?.length) return;
      const length = transport().captured * view.scale;
      const width = Math.min(available, length - x);
      if (!(width > 0)) return;
      box.style.width = width + 'px';
      box.style.visibility = 'visible';
      ctx.clearRect(0, 0, el.width, h);
      ctx.fillStyle = '#b71c23';
      const stride = h / peaks.length;
      peaks.forEach((plane, c) =>
        plane.visible(length / plane.length, x, width, (px, size, value) => {
          const y = clamp(value * stride * 0.96, 1, stride - 1);
          ctx.fillRect(px, c * stride + (stride - y) / 2, Math.max(1, size), y);
        }),
      );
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
        data-channels={recordingPeaks.get(lane)?.length}
        aria-label="Recording in progress"
      />
    </div>
  ) : null;
}

// A touch-friendly equivalent of dropping one file onto an empty track.
// Remember the insertion time even if playback continues in the picker.
function OpenOnLane({ track }: { track: Track }) {
  const picker = useRef<HTMLInputElement>(null);
  const time = useRef(0);
  return (
    <>
      <button
        className="lane-label lane-open"
        aria-label={'Open file on ' + track.name}
        title="Place a file at the playhead"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={() => {
          if (editBlocked()) return;
          time.current = transport().seconds;
          picker.current?.click();
        }}
      >
        <FolderOpen size={14} /> Open file
      </button>
      <input
        hidden
        type="file"
        aria-label={'File for ' + track.name}
        ref={picker}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file && !editBlocked() && session().project.tracks.some((t) => t.id === track.id))
            void openMedia([file], undefined, { lane: track.id, time: time.current });
        }}
      />
    </>
  );
}

// A pointer event in one lane must not rebuild the contents of every
// other track. Off-screen rows retain a header and their exact geometry.
type RowProps = {
  groupColor?: string;
  t: Track;
  i: number;
  rowSize: number;
  rowHeight: number;
  min: number;
  narrow: boolean;
  parameter?: string;
  mode: TrackView;
  layer?: Layers;
  view?: Viewport;
  lib: Library;
  active: Set<string>;
  selectedClip?: string;
  stretchClip?: string;
  live?: boolean;
  dropping: boolean;
  region?: Project['range'];
  onDrag?: (v: boolean) => void;
};
const TrackRow = memo(function TrackRow({
  t: saved,
  groupColor,
  i,
  rowSize,
  rowHeight,
  min,
  narrow,
  parameter,
  mode,
  layer,
  view,
  lib,
  active,
  selectedClip,
  stretchClip,
  live,
  dropping,
  region,
  onDrag,
}: RowProps) {
  const visibleRow = !!view;
  const t = useMonitor(saved, visibleRow && mode === 'automation');
  const rows = layer?.ends.length ?? 1;
  const edited = editedSource(t, lib);
  const target =
    mode === 'stretch' && layer
      ? (
          layer.clips.find((item) => item.clip.id === selectedClip) ??
          layer.clips.find((item) => item.clip.id === stretchClip) ??
          layer.clips[0]
        )?.clip
      : undefined;
  return (
    <div
      data-track-id={t.id}
      data-grouped={!!groupColor}
      data-view={mode}
      data-recording={live}
      data-audio-lane={t.kind === 'audio' ? t.id : undefined}
      className={'arrange-row' + (rowSize < 62 ? ' short-lanes' : '')}
      style={{ '--strip': t.color, '--group': groupColor, height: rowSize } as CSSProperties}
    >
      <TrackHeader
        base={rowHeight}
        size={rowSize}
        min={min}
        t={t}
        index={i}
        narrow={narrow}
        visible={visibleRow}
        mode={mode}
        target={target}
      />
      <div
        className="arrange-lane"
        data-drop={dropping}
        onPointerDown={(e) => {
          if (!view || editBlocked() || e.button !== 0) return;
          setSession({ region: undefined, selected: [], track: t.id });
          seek(snapped(toTime(e, view), session().project, e.shiftKey));
        }}
      >
        {visibleRow && (
          <>
            {layer && <LaneClips layer={layer} lib={lib} color={t.color} view={view} active={active} onDrag={onDrag} />}
            {t.kind === 'audio' && !layer?.clips.length && !live && !region && mode === 'arrange' && (
              <OpenOnLane track={t} />
            )}
            {t.instrument && (
              <MidiLane
                track={t}
                scale={view.scale}
                origin={view.offset / view.scale}
                width={view.visible}
                open={() => showPiano(t.id)}
              />
            )}
            {t.kind !== 'audio' && !t.instrument && mode === 'arrange' && (
              <button
                className="lane-label"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={() => automate(t.id, parameter)}
              >
                {edited ? 'Edited output' : 'Live ' + t.kind} · Automation <ChevronRight size={14} />
              </button>
            )}
            {mode === 'stretch' && (
              <StretchLane track={t} lib={lib} view={view} clips={layer?.clips} rows={rows} onDrag={onDrag} />
            )}
            {mode === 'automation' && <AutomationLane track={t} kind={parameter} view={view} />}
            {region && (
              <div
                className="edit-region"
                style={{ left: region.start * view.scale, width: (region.end - region.start) * view.scale }}
              >
                <i data-region-edge="start" />
                <i data-region-edge="end" />
              </div>
            )}
            {live && <LiveClip view={view} lane={t.id} />}
          </>
        )}
      </div>
    </div>
  );
});

export function Timeline({ reportSize }: { reportSize: (size: LaneSize) => void }) {
  const [scroller, { width, height }] = useSize<HTMLDivElement>();
  // Keep every lane's geometry and name in the DOM for hit testing, focus,
  // long-press selection and drag targets. Only paint the small window of
  // visible canvases, plots and parameter lists plus a scroll margin.
  const [pageTop, setPageTop] = useState(0);
  const project = useConsole((s) => s.project);
  const windowed = project.tracks.length > 16 || project.clips.length > 512;
  const focus = useConsole((s) => (windowed ? s.track : ''));
  const updateTop = (el: HTMLElement) => {
    const top = Math.floor(el.scrollTop / 128) * 128;
    if (pageTop !== top) setPageTop(top);
  };
  useLayoutEffect(() => {
    if (windowed && scroller.current) updateTop(scroller.current);
  }, [windowed, scroller, height]);
  const [holding, hold] = useState<number | null>(null);
  const [drop, setDrop] = useState<Drop | null>(null);

  const lib = useConsole((s) => s.library);
  const { tracks: layers, endTime } = useMemo(() => clipRows(project.clips, lib), [project.clips, lib]);
  const region = useConsole((s) => s.region);
  const automation = useConsole((s) => s.automation);
  const laneTools = useConsole((s) => s.laneTools);
  const resizing = useDesk((s) => s.rowResize);
  const selected = useConsole((s) => s.selected);
  const active = useMemo(() => new Set(selected), [selected]);
  const duration = useConsole((s) => s.duration);
  const {
    zoom,
    offset,
    grid,
    showOutputs,
    pane,
    follow,
    railWidth,
    rowHeight: heightPref,
  } = useDesk(
    useShallow(({ zoom, offset, grid, showOutputs, pane, follow, railWidth, rowHeight }) => ({
      zoom,
      offset: Math.floor(offset / scrollBucket) * scrollBucket,
      grid,
      showOutputs,
      pane,
      follow,
      railWidth,
      rowHeight,
    })),
  );
  const recording = useTransport((s) => s.recording);
  const inProgress = useTransport((s) => (s.recording ? Math.max(1, Math.ceil(s.seconds / 20)) * 20 : 0));
  const limits = railLimits(width, railWidth);
  const rail = limits.size;
  const visible = Math.max(1, width - rail - 12);
  // An edited master may be shorter than its original source material.
  // Keep those later clips accessible when the output source is switched.
  const extent = Math.max(
    duration || 30,
    endTime,
    project.videos?.reduce((n, v) => Math.max(n, v.start + v.length), 0) ?? 0,
    project.range?.end ?? 0,
    project.markers.at(-1)?.time ?? 0,
    project.tempo?.at(-1)?.time ?? 0,
    inProgress,
  );
  const scale = holding ?? Math.min((visible / extent) * zoom, Math.max(visible / extent, 6000000 / extent));
  const length = Math.max(visible, extent * scale);
  const view = useMemo(
    () => ({ offset, visible, scale, rail, extent, scroller }),
    [offset, visible, scale, rail, extent, scroller],
  );
  const windowedArea = paintWindow(offset, visible, length);
  const paint = useMemo(
    () => ({ offset: windowedArea.left, visible: windowedArea.width, screen: visible, scale, rail, extent, scroller }),
    [windowedArea.left, windowedArea.width, visible, scale, rail, extent, scroller],
  );
  const onDrag = useCallback((dragging: boolean) => hold(dragging ? scale : null), [scale]);
  const step = tickSpacing(scale, grid, project.bpm, project.beats);
  const showClock = !!project.tempo && !project.tempoHidden;
  const bars = useMemo(() => {
    if (grid !== 'bars' || !project.tempo || visible <= 1) return;
    const fastest = Math.max(...project.tempo.map((pt) => pt.bpm));
    let stride = project.beats;
    while ((stride * scale * 60) / fastest < 52) stride *= 2;
    return beatLines(project.tempo, paint.offset / scale, (paint.offset + paint.visible + 90) / scale, stride).filter(
      (b) => b.time <= extent,
    );
  }, [grid, project.tempo, project.beats, visible, paint, scale, extent]);
  const numbers = new Map(displayedTracks(project).map((t, i) => [t.id, i]));
  const visibleTracks = arrangementRows(project).filter(
    (t) => !('kind' in t) || t.kind === 'audio' || t.kind === 'instrument' || showOutputs,
  );
  const lanes = visibleTracks.length + (recording?.targets.some((t) => !t.lane) ? 1 : 0);
  const emptyState = showClock
    ? undefined
    : !lanes
      ? 'empty'
      : lanes === 1 && visibleTracks[0] && 'kind' in visibleTracks[0] && visibleTracks[0].kind === 'master'
        ? 'master'
        : undefined;
  // Expanded controls change their own lane's minimum, without changing
  // the height or editing mode of every other track in a dense project.
  const contentHeight = height - (width <= 540 ? 39 : 44);
  const minimum = width < 850 ? 58 : 54;
  const rowHeight = heightPref
    ? clamp(heightPref, minimum, 400)
    : clamp(Math.floor(contentHeight / Math.max(1, lanes)), minimum, 84);
  useLayoutEffect(() => reportSize({ height: rowHeight, minimum }), [minimum, rowHeight, reportSize]);
  useTimelineGestures(view, rowHeight, minimum, zoom);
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
  let top = (width <= 540 ? 39 : 44) + (showClock ? tempoHeight : 0);

  const gridSize = { '--step': bars ? '0px' : step * scale + 'px' } as CSSProperties;
  const vars = {
    '--rail': rail + 'px',
    width: length + rail + 12,
  } as CSSProperties;
  return (
    <div className="timeline-area">
      <RailDivider {...limits} />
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
          if (windowed) updateTop(e.currentTarget);
          if (e.currentTarget.scrollLeft !== desk().offset) adjust({ offset: e.currentTarget.scrollLeft });
        }}
      >
        <div className="arrange-content" data-empty={emptyState} style={vars}>
          <div className="ruler-row" style={gridSize}>
            <div className="rail-tools">
              <AddTracks />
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
            <TimeRuler view={paint} step={step} bars={bars} />
          </div>
          <div className="lane-backdrop" style={gridSize}>
            {bars?.map(({ beat, time }) => <i className="tempo-grid" key={beat} style={{ left: time * scale }} />)}
          </div>
          {showClock && <TempoTrack view={paint} />}
          {drop && (
            <div className="drop-point" style={{ left: rail + drop.time * scale }}>
              <span
                style={{
                  transform: drop.time * scale - desk().offset > visible * 0.6 ? 'translateX(-100%)' : undefined,
                }}
              >
                {project.tracks.find((t) => t.id === drop.lane)?.name ?? 'New tracks'} · {timecode(drop.time, true)}
              </span>
            </div>
          )}
          {visibleTracks.map((t) => {
            if ('members' in t) {
              const show = !windowed || (top + folderHeight >= pageTop - 160 && top <= pageTop + height + 288);
              top += folderHeight;
              return <FolderTrack key={t.id} folder={t} view={show ? paint : undefined} />;
            }
            if (!('kind' in t)) {
              const media = lib.get(t.source);
              if (!media) return null;
              const size = resizing?.id === t.source ? resizing.height : rowPixels(rowHeight, t.heightScale, minimum);
              top += size;
              return (
                <VideoRow
                  key={t.source}
                  lane={t}
                  media={media}
                  view={view}
                  rowHeight={size}
                  base={rowHeight}
                  minimum={minimum}
                  onDrag={onDrag}
                />
              );
            }
            const i = numbers.get(t.id);
            const layer = layers.get(t.id);
            const rows = layer?.ends.length ?? 1;
            const live = recording?.targets.some((v) => v.lane === t.id);
            const mode = trackView(t, laneTools);
            const min = Math.max(minimum, rows * (mode === 'stretch' ? 66 : 41), mode === 'arrange' ? 0 : 90);
            const rowSize =
              resizing?.id === t.id
                ? Math.max(min, resizing.height)
                : rowPixels(rowHeight, project.trackSizes?.[t.id], min);
            const visibleRow =
              !windowed || live || focus === t.id || (top + rowSize >= pageTop - 160 && top <= pageTop + height + 288);
            top += rowSize;
            return (
              <TrackRow
                key={t.id}
                groupColor={parentOf(project, t.id)?.color}
                t={t}
                i={i}
                rowSize={rowSize}
                rowHeight={rowHeight}
                min={min}
                narrow={rail < 176}
                parameter={automation[t.id]}
                mode={mode}
                layer={layer}
                view={visibleRow ? paint : undefined}
                lib={lib}
                active={active}
                selectedClip={mode === 'stretch' ? selected[0] : undefined}
                stretchClip={laneTools[t.id]?.stretchClip}
                live={live}
                dropping={drop?.lane === t.id}
                region={region?.tracks.includes(t.id) ? region : undefined}
                onDrag={visibleRow ? onDrag : undefined}
              />
            );
          })}
          {recording?.targets.some((t) => !t.lane) && (
            <div className="arrange-row" data-recording style={{ height: rowHeight }}>
              <div className="track-head capture-name">{recording.targets[0].name}</div>
              <div className="arrange-lane">
                <LiveClip view={view} />
              </div>
            </div>
          )}
          {emptyState && (
            <div className="empty-arrangement">
              <ListMusic size={28} />
              <strong>Start a session</strong>
              <button
                className="desk-button desk-primary"
                aria-haspopup="dialog"
                onClick={(e) => showChooser(e.currentTarget)}
              >
                Open or record <ChevronDown size={16} />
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
    </div>
  );
}
