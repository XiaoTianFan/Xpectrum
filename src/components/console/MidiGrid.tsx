import { afterBeats, beatAt, pulse, timeAt as secondsAt } from '../../lib/console/tempo';
import { isKit } from '../../lib/console/instrument';
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  forwardRef,
  type KeyboardEvent,
  type PointerEvent,
} from 'react';
import { performedNotes } from '../../lib/console/midiDevices';
import { useConsole } from '../../lib/console/session';
import { transport, useTransport, seek } from '../../lib/console/transport';
import { type Track, clamp, maxTime } from '../../lib/console/model';
import { type MidiNote, noteName, percussionName } from '../../lib/console/instrument';
import { noteOn, noteOff, performanceState, usePerformance, releaseKeys } from '../../lib/console/midiPerformance';
import { noteBounds, quantize, resizeNotes, moveNotes, minDuration } from '../../lib/console/midiNotes';
import {
  type Point,
  type Preview,
  type RollLayout,
  type RollView,
  layout,
  noteIndex,
  noteAt,
  inRectangle,
  lineX,
  timeAt,
  pitchAt,
  paintBoard,
  paintNote,
  context,
} from '../../lib/console/midiPaint';
import { useSize } from './Controls';
import { adjust, useDesk } from './desk';

export type Tool = 'draw' | 'select' | 'erase' | 'pan';
export type GridHandle = {
  focus: () => void;
  zoom: (factor: number) => void;
  rows: (factor: number) => void;
  fit: () => void;
  center: (notes: MidiNote[]) => void;
};
export type NoteChange = (removed: Set<string>, added: MidiNote[], label: string) => boolean;
type Props = {
  track: Track;
  mode: Tool;
  snap: number;
  velocityLane: boolean;
  selected: Set<string>;
  select: (ids: Set<string>) => void;
  update: NoteChange;
  keys: (event: KeyboardEvent<HTMLCanvasElement>) => void;
};

type Drag = {
  id: number;
  type: Tool | 'move' | 'resize' | 'ruler' | 'velocity';
  point: Point;
  time: number;
  pitch: number;
  layout: RollLayout;
  ids: Set<string>;
  notes: MidiNote[];
  note?: MidiNote;
  preview?: Preview;
  selected?: Set<string>;
  snap: number;
  started: boolean;
};
type Pinch = { layout: RollLayout; a: Point; b: Point };

function scaling(l: RollLayout, start: Point, end: Point, scale: number, row: number): RollView {
  scale = clamp(scale, 0.01, 2400);
  row = clamp(row, 10, 44);
  return {
    left: l.left + (start.x - l.keys) / l.scale - (end.x - l.keys) / scale,
    scale,
    row,
    center: l.center - (start.y - (l.ruler + l.bottom) / 2) / l.row + (end.y - (l.ruler + l.bottom) / 2) / row,
  };
}
function audition(code: string, track: string, pitch: number) {
  noteOn(code, pitch, performanceState().velocity, track);
}

function LiveLayer({ frame, track }: { frame: RollLayout; track: string }) {
  const recording = usePerformance((s) => (s.recording?.track === track ? s.recording : undefined));
  const revision = usePerformance((s) => (recording ? s.revision : 0));
  const now = useTransport((s) => (recording ? s.seconds : 0));
  const canvas = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    if (!recording || !canvas.current) return;
    const ctx = context(canvas.current, frame);
    ctx.save();
    ctx.beginPath();
    ctx.rect(frame.keys, frame.ruler, frame.width - frame.keys, frame.height - frame.ruler);
    ctx.clip();
    for (const event of recording.notes) {
      if (event.start > frame.right || (event.end ?? now) < frame.left) continue;
      // Pending wheel gestures still carry absolute worklet timestamps.
      // The final note's normalized expression is drawn after stopping.
      const note = { ...event, expression: undefined, duration: Math.max(0.002, (event.end ?? now) - event.start) };
      paintNote(ctx, frame, note, '#c12a38', false, true);
    }
    ctx.restore();
  }, [frame, recording, revision, now]);
  return recording ? <canvas ref={canvas} className="midi-live" aria-hidden="true" /> : null;
}

function Cursor({ frame, onFollow }: { frame: RollLayout; onFollow: (time: number) => void }) {
  const seconds = useTransport((s) => s.seconds);
  const playing = useTransport((s) => s.phase === 'playing');
  const follow = useDesk((s) => s.follow);
  const previous = useRef(seconds);
  useEffect(() => {
    if (
      (playing || previous.current !== seconds) &&
      follow &&
      frame.width &&
      (seconds < frame.left || seconds > frame.right)
    )
      onFollow(seconds);
    previous.current = seconds;
  }, [seconds, frame, playing, follow, onFollow]);
  if (seconds < frame.left || seconds > frame.right) return null;
  return <div className="midi-line" style={{ left: lineX(frame, seconds) }} aria-hidden="true" />;
}

function fitNotes(frame: RollLayout, { first, end, low, high }: ReturnType<typeof noteBounds>): RollView {
  const w = Math.max(0.25, end - first);
  return {
    left: Math.max(0, first - 0.025 * w),
    scale: clamp(((frame.width - frame.keys) * 0.94) / w, 0.01, 800),
    center: (low + high) / 2,
    row: clamp((frame.bottom - frame.ruler) / (high - low + 2), 10, 26),
  };
}

export const MidiGrid = forwardRef<GridHandle, Props>(function MidiGrid(
  { track, mode, snap, velocityLane, selected, select, update, keys },
  api,
) {
  const [holder, size] = useSize<HTMLDivElement>();
  const ref = useRef<HTMLCanvasElement>(null);
  const [preview, setPreview] = useState<Preview>();
  const [boxIds, setBoxIds] = useState<Set<string>>();
  const [hover, setHover] = useState('');
  const [hint, setHint] = useState('');
  const notes = track.instrument.notes;
  const performance = useConsole((s) => performedNotes(track, s.project));
  const overlay = useMemo(
    () => (performance !== notes && performance.length ? noteIndex(performance) : undefined),
    [notes, performance],
  );
  const muted = track.midiDevices?.recorded === false;
  const all = useMemo(
    () => (overlay && notes.length ? notes.concat(performance) : overlay ? performance : notes),
    [notes, performance, overlay],
  );
  const drums = isKit(track.instrument);
  const p = track.instrument.sampler;
  const centerPitch = drums
    ? 41
    : p?.mode === 'slices'
      ? p.base + Math.min(6, Math.floor(p.slices.length / 2))
      : (p?.root ?? 62);
  const active = useTransport((s) => s.midi);
  const bpm = useConsole((s) => s.project.bpm);
  const clock = useConsole((s) => pulse(s.project));
  const beats = useConsole((s) => s.project.beats);
  const held = usePerformance((s) => s.held);
  const pitches = useMemo(
    () => new Set<number>(held.filter((h) => h.track === track.id).flatMap((h) => h.voices.map((v) => v.pitch))),
    [held, track.id],
  );
  const [view, setView] = useState<RollView>(() => {
    const bounds = noteBounds(all);
    const time = transport().seconds;
    return {
      left: Math.max(0, (time || (bounds.first < maxTime && bounds.first) || 0) - 0.4),
      center: all.length ? (bounds.low + bounds.high) / 2 : centerPitch,
      scale: Math.min(200, bpm),
      row: 16,
    };
  });
  const frame = useMemo(
    () => layout(view, size, drums, velocityLane, clock, beats, snap),
    [view, size, drums, velocityLane, clock, beats, snap],
  );
  // A phrase can be requested before the lazy piano roll is measurable.
  // Consume it once and leave manual panning, zoom and selection intact.
  const phrase = useDesk((s) => s.revealPhrase);
  useLayoutEffect(() => {
    if (phrase?.track !== track.id || !frame.width || frame.bottom <= frame.ruler) return;
    setView(fitNotes(frame, phrase));
    adjust({ revealPhrase: undefined });
  }, [phrase, track.id, frame]);
  const index = useMemo(() => noteIndex(notes), [notes]);
  const visible = useMemo(() => index(frame), [index, frame]);
  const generated = useMemo(() => overlay?.(frame), [overlay, frame]);
  const drag = useRef<Drag>(null);
  const contacts = useRef(new Map<number, Point>());
  const playing = useRef(new Map<number, number>());
  const pinch = useRef<Pinch>(null);
  const wasDrums = useRef(centerPitch);
  useEffect(() => {
    if (wasDrums.current !== centerPitch && !notes.length) setView((v) => ({ ...v, center: centerPitch }));
    wasDrums.current = centerPitch;
  }, [centerPitch, notes.length]);
  useEffect(() => () => releaseKeys('grid:'), [track.id]);
  useLayoutEffect(() => {
    paintBoard(ref.current, frame, visible, boxIds ?? selected, preview, pitches, generated, muted);
  }, [frame, visible, boxIds, selected, preview, pitches, generated, muted]);
  const follow = useCallback(
    (time: number) => {
      if (!drag.current && !pinch.current) setView((v) => ({ ...v, left: time - 0.05 * (frame.right - frame.left) }));
    },
    [frame],
  );
  useEffect(() => {
    if (!active || !pitches.size || drag.current || pinch.current) return;
    const pitch = Number(Array.from(pitches).at(-1));
    const bottom = frame.top - (frame.bottom - frame.ruler) / frame.row;
    if (pitch > frame.top + 0.01 || pitch < bottom + 0.99)
      setView((v) => (v.center === pitch ? v : { ...v, center: pitch }));
  }, [active, pitches, frame]);

  const focus = () => ref.current?.focus({ preventScroll: true });
  useImperativeHandle(
    api,
    () => ({
      focus,
      zoom: (factor) => {
        const line = lineX(frame, transport().seconds);
        const point = {
          x: line >= frame.keys && line < frame.width ? line : (frame.keys + frame.width) / 2,
          y: (frame.ruler + frame.bottom) / 2,
        };
        setView(scaling(frame, point, point, frame.scale * factor, frame.row));
      },
      rows: (factor) => setView((v) => ({ ...v, row: clamp(v.row * factor, 10, 44) })),
      fit: () => {
        if (!all.length) {
          setView({ left: 0, center: centerPitch, row: 16, scale: bpm });
          return;
        }
        setView(fitNotes(frame, noteBounds(all)));
      },
      center: (items) => {
        if (!items.length) return;
        const { first, end, low, high } = noteBounds(items);
        const offTime = first < frame.left || end > frame.right;
        const offPitch = high > frame.top || low < frame.top + 1 - (frame.bottom - frame.ruler) / frame.row;
        setView((v) => ({
          ...v,
          left: offTime ? Math.max(0, first - 0.05 * (frame.right - frame.left)) : v.left,
          center: offPitch ? (low + high) / 2 : v.center,
        }));
      },
    }),
    [frame, bpm, centerPitch, all],
  );
  useEffect(() => {
    const element = ref.current;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (drag.current || pinch.current) return;
      const rect = element.getBoundingClientRect();
      const p = { x: e.clientX - rect.left, y: e.clientY - rect.top };
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 140 : 1;
      if (e.ctrlKey || e.metaKey) {
        const factor = Math.exp(-clamp(e.deltaY * unit * 0.003, -1, 1));
        setView(
          scaling(
            frame,
            p,
            p,
            e.shiftKey ? frame.scale : frame.scale * factor,
            e.shiftKey ? frame.row * factor : frame.row,
          ),
        );
      } else {
        const dx = e.shiftKey ? e.deltaY || e.deltaX : e.deltaX;
        const dy = e.shiftKey ? 0 : e.deltaY;
        setView({
          ...frame,
          left: clamp(frame.left + (dx * unit) / frame.scale, 0, maxTime),
          center: clamp(frame.center - (dy * unit) / frame.row, 0, 127),
        });
      }
    };
    element.addEventListener('wheel', wheel, { passive: false });
    return () => element.removeEventListener('wheel', wheel);
  }, [frame]);

  const point = (e: PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };
  function play(id: number, pitch: number) {
    if (playing.current.get(id) === pitch) return;
    const key = 'grid:' + id;
    if (playing.current.has(id)) noteOff(key);
    playing.current.set(id, pitch);
    audition(key, track.id, pitch);
  }
  function release(id: number) {
    if (playing.current.delete(id)) noteOff('grid:' + id);
  }
  function resizeZone(l: RollLayout, n: MidiNote, p: Point, touch: boolean) {
    return (
      p.x - lineX(l, n.start) > Math.max(2, n.duration * l.scale - Math.min(touch ? 15 : 8, n.duration * l.scale * 0.4))
    );
  }
  function ghost(d: Drag, added: MidiNote[], box?: Preview['box']) {
    d.preview = { removed: d.ids, added, box };
    setPreview(d.preview);
    if (added.length) {
      const n = added.find((note) => note.id === d.note?.id) ?? added[0];
      setHint(
        (drums ? percussionName(n.pitch) : noteName(n.pitch)) +
          ' · ' +
          n.start.toFixed(3) +
          ' s · ' +
          Math.round(n.duration * 1000) +
          ' ms · ' +
          n.velocity,
      );
    }
  }
  function reset() {
    drag.current = null;
    setPreview(undefined);
    setBoxIds(undefined);
    setHint('');
    setHover('');
  }
  function down(e: PointerEvent<HTMLCanvasElement>) {
    if (e.button !== 0 && e.button !== 1 && e.button !== 2) return;
    e.preventDefault();
    focus();
    const p = point(e);
    const id = e.pointerId;
    e.currentTarget.setPointerCapture(id);
    const pitch = pitchAt(frame, p.y);
    if (p.x < frame.keys && p.y >= frame.ruler && p.y < frame.bottom) {
      play(id, pitch);
      return;
    }
    contacts.current.set(id, p);
    if (contacts.current.size > 1) {
      if (drag.current) release(drag.current.id);
      reset();
      if (contacts.current.size === 2) {
        const [a, b] = contacts.current.values();
        pinch.current = { layout: frame, a, b };
      }
      return;
    }
    const snapNow = e.altKey ? 0 : snap;
    const time = timeAt(frame, p.x);
    const d: Drag = {
      id,
      type: mode,
      point: p,
      time,
      pitch,
      layout: frame,
      snap: snapNow,
      started: false,
      notes: [],
      ids: new Set(),
    };
    drag.current = d;
    if (p.y < frame.ruler) {
      d.type = 'ruler';
      seek(quantize(time, snapNow, clock));
      return;
    }
    if (mode === 'pan' || e.button === 1 || active) {
      d.type = 'pan';
      return;
    }
    const n = noteAt(frame, visible, p);
    if (mode === 'erase' || e.button === 2) {
      d.type = 'erase';
      if (n) d.ids.add(n.id);
      ghost(d, []);
      return;
    }
    if (n) {
      if (e.shiftKey) {
        const ids = new Set(selected);
        if (ids.has(n.id)) ids.delete(n.id);
        else ids.add(n.id);
        select(ids);
        reset();
        return;
      }
      d.ids = selected.has(n.id) ? new Set(selected) : new Set([n.id]);
      d.notes = notes.filter((note) => d.ids.has(note.id));
      d.note = n;
      select(d.ids);
      if (p.y >= frame.bottom) {
        d.type = 'velocity';
        move(e);
        return;
      }
      d.type = resizeZone(frame, n, p, e.pointerType === 'touch') ? 'resize' : 'move';
      play(id, n.pitch);
      return;
    }
    if (mode === 'select' || e.shiftKey || p.y >= frame.bottom) {
      d.type = 'select';
      d.selected = e.shiftKey ? new Set(selected) : new Set<string>();
      setBoxIds(d.selected);
      return;
    }
    const start = clamp(
      snapNow ? secondsAt(clock, Math.floor(beatAt(clock, time) / snapNow + 1e-7) * snapNow) : time,
      0,
      maxTime - minDuration,
    );
    d.note = {
      id: crypto.randomUUID(),
      start,
      pitch,
      velocity: performanceState().velocity,
      duration: Math.min(afterBeats(clock, start, snapNow || 0.5) - start, maxTime - start),
    };
    ghost(d, [d.note]);
    play(id, pitch);
  }

  function move(e: PointerEvent<HTMLCanvasElement>) {
    const p = point(e),
      id = e.pointerId;
    if (!contacts.current.has(id)) {
      if (playing.current.has(id)) {
        play(id, pitchAt(frame, clamp(p.y, frame.ruler, frame.bottom - 1)));
      } else if (e.pointerType === 'mouse') {
        const n = noteAt(frame, visible, p);
        setHover(
          p.x < frame.keys
            ? 'pointer'
            : p.y < frame.ruler
              ? 'col-resize'
              : mode === 'pan' || active
                ? 'grab'
                : mode === 'erase'
                  ? 'crosshair'
                  : p.y >= frame.bottom
                    ? 'ns-resize'
                    : !n
                      ? 'crosshair'
                      : resizeZone(frame, n, p, false)
                        ? 'ew-resize'
                        : 'move',
        );
      }
      return;
    }
    contacts.current.set(id, p);
    if (pinch.current && contacts.current.size === 2) {
      const { a, b, layout: l } = pinch.current;
      const [u, v] = contacts.current.values();
      const start = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const end = { x: (u.x + v.x) / 2, y: (u.y + v.y) / 2 };
      const scale = Math.abs(a.x - b.x) < 25 ? 1 : Math.abs(u.x - v.x) / Math.abs(a.x - b.x);
      const rows = Math.abs(a.y - b.y) < 25 ? 1 : Math.abs(u.y - v.y) / Math.abs(a.y - b.y);
      setView(scaling(l, start, end, l.scale * clamp(scale, 0.1, 10), l.row * clamp(rows, 0.1, 10)));
      return;
    }
    const d = drag.current;
    if (!d || d.id !== id) return;
    const { layout: l, point: q, note: n } = d;
    const dy = p.y - q.y,
      dx = p.x - q.x;
    if (Math.hypot(dx, dy) >= 3) d.started = true;
    const pitch = pitchAt(l, clamp(p.y, l.ruler, l.bottom - 1));
    const time = timeAt(l, p.x);
    const step = e.altKey ? 0 : d.snap;
    switch (d.type) {
      case 'ruler':
        seek(quantize(time, step, l.clock));
        return;
      case 'pan':
        setView(scaling(l, q, p, l.scale, l.row));
        return;
      case 'select': {
        const box = { start: q, end: p };
        const ids = new Set(d.selected);
        for (const hit of inRectangle(l, visible, box)) ids.add(hit.id);
        setBoxIds(ids);
        ghost(d, [], box);
        return;
      }
      case 'erase': {
        const hit = noteAt(l, visible, p);
        if (hit && !d.ids.has(hit.id)) {
          d.ids.add(hit.id);
          ghost(d, []);
        }
        return;
      }
      case 'velocity': {
        const value = clamp(Math.round(((l.height - p.y) * 127) / (l.height - l.bottom - 4)), 1, 127);
        ghost(
          d,
          d.notes.map((note) => ({ ...note, velocity: clamp(note.velocity + value - n.velocity, 1, 127) })),
        );
        return;
      }
    }
    if (!d.started) return;
    if (d.type === 'draw') {
      let start = n.start,
        end = n.start + n.duration;
      if (Math.abs(dx) > 3) {
        if (time < start) start = clamp(quantize(time, step, l.clock), 0, start);
        else
          end = clamp(
            quantize(time, step, l.clock),
            step ? afterBeats(clock, start, step) : start + minDuration,
            maxTime,
          );
      }
      ghost(d, [{ ...n, start, pitch, duration: Math.max(minDuration, end - start) }]);
      play(id, pitch);
    } else if (d.type === 'move') {
      const next = moveNotes(
        d.notes,
        quantize(n.start + dx / l.scale, step, l.clock) - n.start,
        pitch - d.pitch,
        l.clock,
        n.start,
      );
      ghost(d, next);
      play(id, next.find((note) => note.id === n.id).pitch);
    } else if (d.type === 'resize') {
      const end = n.start + n.duration;
      ghost(d, resizeNotes(d.notes, quantize(end + dx / l.scale, step, l.clock) - end));
    }
  }

  function finish(e: PointerEvent<HTMLCanvasElement>) {
    const id = e.pointerId;
    release(id);
    if (!contacts.current.delete(id)) return;
    if (contacts.current.size < 2) pinch.current = null;
    const d = drag.current;
    if (!d || d.id !== id) return;
    reset();
    if (e.type !== 'pointerup' || active) return;
    if (d.type === 'select') {
      select(boxIds ?? d.selected);
      return;
    }
    const action = {
      move: 'Move notes',
      resize: 'Resize notes',
      draw: 'Draw note',
      erase: 'Delete notes',
      velocity: 'Note velocity',
    };
    if (!d.preview || d.type === 'pan' || d.type === 'ruler' || (!d.preview.added.length && !d.ids.size)) return;
    update(d.ids, d.preview.added, action[d.type]);
  }

  return (
    <div ref={holder} className="midi-view">
      <canvas
        className="midi-board"
        tabIndex={0}
        ref={ref}
        role="application"
        aria-label="Piano roll note grid"
        aria-keyshortcuts="Delete ArrowUp ArrowDown ArrowLeft ArrowRight"
        title="Drag to draw, move or resize · Ruler to seek · Wheel to scroll · Pinch or Ctrl + wheel to zoom"
        style={{ cursor: hover || 'crosshair' }}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={finish}
        onPointerCancel={finish}
        onLostPointerCapture={finish}
        onContextMenu={(e) => e.preventDefault()}
        onKeyDown={keys}
      />
      <LiveLayer frame={frame} track={track.id} />
      <Cursor frame={frame} onFollow={follow} />
      {hint && <span className="midi-note-tip">{hint}</span>}
    </div>
  );
});
