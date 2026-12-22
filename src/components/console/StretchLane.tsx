import { useEffect, useMemo, useRef, useState, type ReactNode, type PointerEvent } from 'react';
import { ChevronDown, Pin, RotateCcw, Spline, Waves } from 'lucide-react';
import { editOutput } from '../../lib/console/actions';
import { change, commit, session, setSession, useConsole, setLaneTools } from '../../lib/console/session';
import {
  clamp,
  clipLength,
  editedSource,
  maxTime,
  newStrip,
  printFor,
  snapped,
  timecode,
  type Clip,
  type ClipWarp,
  type Library,
  type Media,
  type Track,
} from '../../lib/console/model';
import { editCurve } from '../../lib/console/curveEdit';
import {
  addPin,
  applyClipWarp,
  applyMidiWarp,
  durationOf,
  editForClip,
  midiWarp,
  movePin,
  newWarp,
  setDurationPercent,
} from '../../lib/console/timing';
import { warpAudio } from '../../lib/console/warpAudio';
import { useAppStore } from '../../store';
import { adjust } from './desk';
import { drag, Popover } from './Controls';
import { editBlocked, toTime, type Viewport } from './timelineGestures';
import { Waveform } from './Waveform';

type Target = {
  track: Track;
  clip?: Clip;
  source?: Media;
  start: number;
  length: number;
  edit: ClipWarp;
  rate: number;
};
function timing(track: Track, lib: Library, clip?: Clip): Target | undefined {
  if (!track) return;
  if (clip) {
    const source = lib.get(clip.source),
      length = clipLength(clip, lib);
    if (!source || !length) return;
    return {
      track,
      clip,
      source,
      start: clip.start,
      length,
      edit: editForClip(clip, lib),
      rate: source.buffer.sampleRate,
    };
  }
  if (track.instrument) {
    const edit = midiWarp(track);
    if (edit) return { track, start: edit.sourceStart, length: durationOf(edit), edit, rate: 48000 };
    return;
  }
  if (track.kind === 'audio') return;
  const source = printFor(track, lib);
  if (!source || track.live) return;
  const rate = source.buffer.sampleRate;
  const edit = track.warp ?? newWarp(0, source.buffer.duration);
  return { track, source, start: 0, length: durationOf(edit, rate), edit, rate };
}
function focus(target: Target) {
  const { track, clip } = target;
  if (clip && session().laneTools[track.id]?.stretchClip !== clip.id) setLaneTools(track.id, { stretchClip: clip.id });
  setSession({ track: track.id, selected: clip ? [clip.id] : [] });
}
function apply(target: Target, edit: ClipWarp, reset = false) {
  if (editBlocked()) return;
  const { track, clip } = target;
  const { library, project } = session();
  // A pointer gesture can outlive an undo or a media close.
  if (!project.tracks.some((t) => t.id === track.id)) return;
  if (clip && project.clips.find((c) => c.id === clip.id) !== clip) return;
  const label = reset ? 'Reset stretch' : 'Time stretch · ' + track.name;
  try {
    if (clip) {
      const result = applyClipWarp(clip, edit, library, reset);
      commit(label, (p) => ({ ...p, clips: p.clips.map((c) => (c.id === clip.id ? result : c)) }));
    } else if (track.instrument) {
      const fresh = project.tracks.find((t) => t.id === track.id);
      if (fresh.instrument.notes === track.instrument.notes) change(track.id, applyMidiWarp(fresh, edit, reset), label);
    } else {
      const size = durationOf(edit, target.rate);
      if (size > maxTime || size * target.rate * target.source.buffer.numberOfChannels > 160_000_000)
        throw new Error('Shorten the snapshot before stretching this far.');
      change(
        track.id,
        { warp: reset ? undefined : edit, live: false, ...(!reset && !track.edited && { edited: newStrip() }) },
        label,
      );
    }
  } catch (e) {
    useAppStore.getState().setProcessingWarning((e as Error).message);
  }
}

function Preparation({ target }: { target: Target }) {
  const [status, update] = useState<number>();
  const source = target.source?.buffer;
  const edit = target.clip?.warp ?? target.track.warp;
  useEffect(() => {
    update(undefined);
    if (!source || !edit) return;
    const job = new AbortController();
    const handle = window.setTimeout(() => {
      update(0);
      void warpAudio(source, edit, job.signal, (p) => update(Math.floor(100 * p))).then(
        () => update(undefined),
        (error) => {
          if (!job.signal.aborted) {
            update(undefined);
            useAppStore.getState().setProcessingWarning(error.message);
          }
        },
      );
    }, 90);
    return () => {
      clearTimeout(handle);
      job.abort();
    };
  }, [source, edit]);
  return status != null ? <small role="status">Stretching {status}%</small> : null;
}

export function StretchToolbar({ draw, channel, clipTarget }: { draw: ReactNode; channel: Track; clipTarget?: Clip }) {
  const lib = useConsole((s) => s.library);
  const target = useMemo(() => timing(channel, lib, clipTarget), [channel, clipTarget, lib]);
  const [anchor, setAnchor] = useState<DOMRect>();
  if (!target)
    return (
      <small className="stretch-prompt">
        {channel.instrument ? 'No active notes' : channel.kind === 'audio' ? 'Add an audio clip' : 'Live routing'}
      </small>
    );
  const { track, clip, edit, length } = target;
  const curve = edit.mode === 'curve';
  const put = (next: ClipWarp) => {
    focus(target);
    apply(target, next);
  };
  const mode = (key: ClipWarp['mode']) => {
    adjust({ regionTool: false });
    if (key !== edit.mode) put(setDurationPercent({ ...edit, mode: key }, edit.percent));
  };
  return (
    <>
      <span className="timeline-group stretch-mode" role="group" aria-label="Stretch mode">
        <button aria-label="Pins" title="Pins" aria-pressed={!curve} onClick={() => mode('interval')}>
          <Pin size={15} />
          <span>Pins</span>
        </button>
        <button aria-label="Curve" title="Curve" aria-pressed={curve} onClick={() => mode('curve')}>
          <Spline size={15} />
          <span>Curve</span>
        </button>
      </span>
      {curve && draw}
      <button
        className="stretch-settings"
        data-curve-mode={curve}
        aria-label="Stretch settings"
        title="Stretch settings"
        onClick={(e) => setAnchor(e.currentTarget.getBoundingClientRect())}
      >
        <span>
          {track.instrument ? 'MIDI' : !edit.preserve ? 'Tape' : edit.algorithm === 'music' ? 'Music' : 'Rhythm'} ·{' '}
        </span>
        {+((length / edit.sourceLength) * 100).toFixed(1)}%<ChevronDown size={14} />
      </button>
      <Preparation target={target} />
      {anchor && (
        <Popover title="Stretch settings" anchor={anchor} className="stretch-menu" close={() => setAnchor(undefined)}>
          <strong>{track.name}</strong>
          {!track.instrument && (
            <label>
              Algorithm
              <select
                aria-label="Stretch algorithm"
                value={edit.preserve ? edit.algorithm : 'tape'}
                onChange={(e) =>
                  put({
                    ...edit,
                    preserve: e.target.value !== 'tape',
                    algorithm:
                      e.target.value === 'tape' ? edit.algorithm : e.target.value === 'rhythm' ? 'rhythm' : 'music',
                  })
                }
              >
                <option value="music">Music · preserve pitch</option>
                <option value="rhythm">Rhythm · preserve transients</option>
                <option value="tape">Tape · change pitch</option>
              </select>
            </label>
          )}
          <label>
            {curve ? 'Base duration (%)' : 'Duration (%)'}
            <input
              type="number"
              min={curve ? 25 : 12.5}
              max={curve ? 400 : 800}
              step=".1"
              key={edit.percent}
              defaultValue={+edit.percent.toFixed(4)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
              }}
              onBlur={(e) => {
                const v = e.currentTarget.valueAsNumber;
                if (Number.isFinite(v) && v > 0 && Math.abs(v - edit.percent) > 0.00006) {
                  const next = setDurationPercent(edit, v);
                  e.currentTarget.value = String(+next.percent.toFixed(4));
                  put(next);
                } else e.currentTarget.value = String(+edit.percent.toFixed(4));
              }}
            />
          </label>
          <small>
            Source {timecode(edit.sourceLength, true)} · Result {timecode(length, true)}
          </small>
          <small>
            {curve
              ? 'Above center lengthens a passage. Below center shortens it.'
              : 'Tap to pin. Drag a pin to change timing. Double-tap an interior pin to remove it.'}
          </small>
          <button
            aria-label="Reset stretch"
            title="Reset stretch"
            disabled={!(clip?.warp || track.warp)}
            onClick={() => {
              apply(target, edit, true);
              setAnchor(undefined);
            }}
          >
            <RotateCcw size={15} /> Reset stretch
          </button>
          {!track.instrument && !clip && (
            <button
              onClick={() => {
                change(track.id, { live: true }, 'Use live routing');
                setAnchor(undefined);
              }}
            >
              Return to live routing
            </button>
          )}
        </Popover>
      )}
    </>
  );
}

function pinEdit(edit: ClipWarp, y: number, index: number) {
  if (index === 0) return edit;
  return movePin(edit, index, y);
}

function WarpOverlay({
  target,
  view,
  row,
  rows,
  onDrag,
}: {
  key?: string;
  target: Target;
  view: Viewport;
  row: number;
  rows: number;
  onDrag: (v: boolean) => void;
}) {
  const { track, clip, start, length, rate } = target;
  const active = useConsole((s) => s.track === track.id && (!clip || s.selected[0] === clip.id));
  const [draft, setDraft] = useState<ClipWarp>();
  const [hint, setHint] = useState<string>();
  const tap = useRef<{ index: number; time: number }>(null);
  const edit = draft ?? target.edit;
  const curve = edit.mode === 'curve';
  const width = (draft ? durationOf(edit, rate) : length) * view.scale;
  const x = start * view.scale;
  const from = Math.max(0, view.offset - x - 20),
    to = Math.min(width, view.offset + view.visible - x + 20);
  const remove = (index: number) => {
    if (index <= 0 || index >= edit.pins.length - 1) return;
    apply(target, { ...edit, pins: edit.pins.filter((_, i) => i !== index) });
  };
  function begin(e: PointerEvent<HTMLDivElement>) {
    if (!e.isPrimary || e.button || editBlocked()) return;
    const initial = target.edit;
    const scale = view.scale;
    const bounds = e.currentTarget.getBoundingClientRect();
    const span = Math.max(1, bounds.width);
    const hit = Number((e.target as HTMLElement).closest<HTMLElement>('[data-anchor]')?.dataset.anchor ?? -1);
    const raw = toTime(e, view);
    const base = snapped(raw, session().project, e.shiftKey);
    const fraction = clamp((base - start) / length, 0, 1);
    let next = initial;
    let index = hit,
      moved = false;
    focus(target);
    const time = performance.now();
    if (!curve && hit >= 0) {
      if (e.altKey || (tap.current?.index === hit && time - tap.current.time < 400)) {
        tap.current = null;
        remove(hit);
        e.stopPropagation();
        return;
      }
    }
    tap.current = null;
    if (!curve && hit < 0) {
      const placed = addPin(initial, fraction);
      next = placed.edit;
      index = placed.index;
    }
    const pinned = next;
    const pinStart = curve ? 0 : pinned.pins[index]?.y * length;
    const mode = e.altKey ? 'erase' : (session().laneTools[track.id]?.drawing ?? 'point');
    const points = initial.curve.map((p) => ({ time: p.x, value: p.y }));
    const origin = {
      time: fraction,
      value: clamp(1 - (2 * (e.clientY - bounds.top - 11)) / Math.max(1, bounds.height - 22), -1, 1),
    };
    const path: typeof points = [];
    let revised = points;
    const set = (point: typeof origin) => {
      const endpoint = hit === 0 || hit === points.length - 1;
      if (endpoint && mode === 'point') point.time = points[hit].time;
      revised = editCurve(
        mode === 'point' || mode === 'line' ? points : revised,
        path,
        mode,
        hit,
        origin,
        point,
        1 / span,
      );
      const curve = revised.map((q) => ({ x: q.time, y: q.value }));
      if (!curve.length) curve.push({ x: 0, y: 0 });
      if (curve[0].x > 0) curve.unshift({ x: 0, y: initial.curve[0].y });
      if (curve.at(-1).x < 1) curve.push({ x: 1, y: initial.curve.at(-1).y });
      if (curve.length > 10000) return;
      next = { ...initial, curve };
      setDraft(next);
      setHint(Math.round(2 ** point.value * initial.percent) + '%');
    };
    onDrag(true);
    if (curve) {
      if (hit < 0 || mode !== 'point') set(origin);
    } else setDraft(next);
    const sx = e.clientX,
      sy = e.clientY;
    drag(
      e,
      (event) => {
        if (!moved && Math.hypot(event.clientX - sx, event.clientY - sy) < 3) return;
        moved = true;
        const el = view.scroller.current;
        const area = el.getBoundingClientRect();
        if (event.clientX > area.right - 10) el.scrollLeft += 14;
        else if (event.clientX < area.left + view.rail + 10) el.scrollLeft -= 14;
        const seconds = (event.clientX - area.left - view.rail + el.scrollLeft) / scale;
        const p = session().project;
        if (curve) {
          const at = snapped(seconds, p, event.shiftKey);
          set({
            time: clamp((at - start) / length, 0, 1),
            value: clamp(1 - (2 * (event.clientY - bounds.top - 11)) / Math.max(1, bounds.height - 22), -1, 1),
          });
        } else if (index > 0) {
          const desired = snapped(start + pinStart + seconds - raw, p, event.shiftKey) - start;
          next = pinEdit(pinned, desired, index);
          setDraft(next);
          setHint(timecode(start + durationOf(next, rate) * next.pins[index].y, true));
        }
      },
      (event) => {
        onDrag(false);
        setDraft(undefined);
        setHint(undefined);
        if (event.type !== 'pointerup') return;
        if (!moved && !curve && hit >= 0) tap.current = { index: hit, time: performance.now() };
        if (next !== initial) apply(target, next);
      },
      view.scroller.current,
    );
  }
  const showWave = !!target.source && (!clip || !!draft);
  const dots = curve ? edit.curve : edit.pins;
  let previous = -Infinity;
  return (
    <div
      className={'warp-map' + (curve ? ' curve' : '')}
      data-active={active}
      data-dragging={!!draft}
      role="group"
      aria-label={'Stretch · ' + track.name}
      style={{
        left: x,
        width: Math.max(6, width),
        top: 'calc(' + (100 * row) / rows + '% + 3px)',
        height: 'calc(' + 100 / rows + '% - 6px)',
      }}
      onPointerDown={begin}
    >
      {showWave && to > from && (
        <Waveform
          audio={target.source.buffer}
          warp={edit}
          from={from}
          to={to}
          duration={width / view.scale}
          offset={0}
          color={track.color}
          scale={view.scale}
          gain={clip?.gain ?? 0}
          fadeIn={clip?.fadeIn ?? 0}
          fadeOut={clip?.fadeOut ?? 0}
        />
      )}
      <div className="warp-drawing">
        {curve && (
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
            <line
              x1="0"
              x2="100"
              y1="50"
              y2="50"
              vectorEffect="non-scaling-stroke"
              stroke="#202124"
              strokeWidth="1"
              strokeDasharray="3 3"
              opacity=".5"
            />
            <polyline
              points={dots.map((p) => p.x * 100 + ',' + (50 - 50 * p.y)).join(' ')}
              fill="none"
              vectorEffect="non-scaling-stroke"
              stroke="currentColor"
              strokeWidth={2}
            />
          </svg>
        )}
        {dots.map((point, index) => {
          const px = (curve ? point.x : point.y) * width;
          if (px < from || px > to) return null;
          const end = index === dots.length - 1;
          if (!end && index && px - previous < (curve ? 9 : 4)) return null;
          previous = px;
          const title = curve
            ? 'Stretch point ' + (index + 1)
            : !index
              ? 'Clip start'
              : end
                ? 'Stretch clip end'
                : 'Stretch pin ' + index;
          return (
            <button
              key={index}
              className={'warp-handle' + (end ? ' last' : '')}
              data-anchor={index}
              aria-label={title + ' · ' + track.name}
              title={title + ' · ' + timecode(start + px / view.scale, true)}
              style={{ left: px, top: curve ? 50 - 50 * point.y + '%' : undefined }}
              onKeyDown={(e) => {
                if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Delete', 'Backspace'].includes(e.key)) return;
                e.preventDefault();
                if (e.key === 'Delete' || e.key === 'Backspace') {
                  if (!curve) remove(index);
                  else if (!end && index) apply(target, { ...edit, curve: dots.filter((_, i) => i !== index) });
                } else if (curve) {
                  const delta = e.key === 'ArrowUp' ? 0.02 : e.key === 'ArrowDown' ? -0.02 : 0;
                  const dx =
                    !index || end ? 0 : (+(e.key === 'ArrowRight') - +(e.key === 'ArrowLeft')) / Math.max(1, width);
                  const pt = {
                    x: dx ? clamp(point.x + dx, dots[index - 1].x + 1e-6, dots[index + 1].x - 1e-6) : point.x,
                    y: clamp(point.y + delta, -1, 1),
                  };
                  apply(target, { ...edit, curve: dots.map((p, i) => (i === index ? pt : p)) });
                } else if (index) {
                  const direction = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : -1;
                  apply(target, movePin(edit, index, (px + direction * (e.shiftKey ? 10 : 1)) / view.scale));
                }
              }}
            />
          );
        })}
      </div>
      {hint && <output style={{ left: Math.max(0, view.offset - x) + 8 }}>{hint}</output>}
    </div>
  );
}

export function StretchLane({
  track,
  lib,
  view,
  clips,
  rows,
  onDrag,
}: {
  track: Track;
  lib: Library;
  view: Viewport;
  clips?: { clip: Clip; row: number; end: number }[];
  rows: number;
  onDrag: (state: boolean) => void;
}) {
  if (track.kind === 'audio')
    return (clips ?? []).map(({ clip, row, end }) => {
      if (end * view.scale < view.offset - 10 || clip.start * view.scale > view.offset + view.visible + 10) return null;
      const target = timing(track, lib, clip);
      if (!target) return null;
      return <WarpOverlay key={clip.id} {...{ target, view, row, rows, onDrag }} />;
    });
  const target = timing(track, lib);
  if (track.instrument && (!target || editedSource(track, lib)))
    return (
      <button
        className="lane-label"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={() => {
          if (editedSource(track, lib)) change(track.id, { live: true }, 'Use MIDI');
          else adjust({ bottom: 'piano', pane: 'both' });
          setSession({ track: track.id, selected: [] });
        }}
      >
        {editedSource(track, lib) ? 'Use MIDI' : 'Add notes'}
      </button>
    );
  if (!target)
    return (
      <button
        className="lane-label"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={async () => {
          setSession({ track: track.id, selected: [] });
          if (track.live && track.warp && printFor(track, lib))
            change(track.id, { live: false }, 'Use stretched snapshot');
          else await editOutput(track.id, false, true);
        }}
        title="Capture the channel output for stretching. Upstream routing stays available."
      >
        <Waves size={14} />
        {track.live && track.warp ? 'Use stretched snapshot' : 'Capture mix to stretch'}
      </button>
    );
  return <WarpOverlay target={target} view={view} rows={1} row={0} onDrag={onDrag} />;
}
