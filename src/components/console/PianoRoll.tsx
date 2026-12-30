import {
  lazy,
  memo,
  Suspense,
  useMemo,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
} from 'react';
import { Piano, SlidersHorizontal } from 'lucide-react';
import { useConsole, session, change, setSession } from '../../lib/console/session';
import { useTransport, recordingPhase } from '../../lib/console/transport';
import { type Track, clamp, maxTime, snapped } from '../../lib/console/model';
import { instrumentName, noteSummary } from '../../lib/console/instrument';
import { performedNotes, shiftPerformance } from '../../lib/console/midiDevices';
import { noteBounds } from '../../lib/console/midiNotes';
import { usePerformance, toggleMidiTake } from '../../lib/console/midiPerformance';
import { useSize, tapAfterDrag } from './Controls';
import { showRecordingKeys, editDevicePanel } from './desk';
import './midi.css';

const Editor = lazy(() => import('./MidiEditor'));

export function PianoRoll({ track }: { track: Track }) {
  return track?.instrument ? (
    <Suspense
      fallback={
        <div className="midi-loading" role="status">
          Opening piano roll…
        </div>
      }
    >
      <Editor key={track.id} track={track} />
    </Suspense>
  ) : null;
}

export function InstrumentPanel({ track }: { track: Track }) {
  if (!track.instrument) return null;
  const name = instrumentName(track.instrument);
  return (
    <button
      type="button"
      className="midi-patch-button"
      aria-label={'Edit instrument · ' + track.name}
      title={track.instrument.sampler ? name : 'Synthesizer · ' + name}
      onClick={(e) => {
        e.stopPropagation();
        setSession({ track: track.id, selected: [] });
        editDevicePanel(track.id);
      }}
    >
      <SlidersHorizontal size={13} />
      <span>{name}</span>
    </button>
  );
}

export function MidiRecord({ track }: { track?: Track }) {
  const active = useTransport((s) => s.midi);
  const busy = useTransport((s) => recordingPhase(s.phase));
  if (!active && !track?.instrument) return null;
  const label = active ? 'Stop MIDI recording' : 'Record MIDI';
  return (
    <button
      type="button"
      className="red-record"
      onTouchStart={tapAfterDrag}
      aria-label={label}
      title={label + ' · R'}
      aria-pressed={active}
      disabled={!active && busy}
      onClick={() => {
        if (!active) showRecordingKeys(track.id);
        toggleMidiTake(track);
      }}
    >
      <i />
    </button>
  );
}

type LaneProps = { track: Track; scale: number; origin: number; width: number; open: () => void };
type Move = { pointer: number; x: number; y: number; moved: boolean; offset: number };

// A single arrangement block per instrument. The bitmap is restricted to
// the visible time span, even at the highest timeline zoom.
export const MidiLane = memo(function MidiLane(props: LaneProps) {
  const recording = usePerformance((s) => s.recording?.track === props.track.id);
  const selected = useConsole((s) => s.track === props.track.id);
  const notes = useConsole((s) => performedNotes(props.track, s.project));
  if (!props.track.instrument) return null;
  if (!notes.length && !recording) {
    return (
      <button
        className="midi-empty"
        data-midi-clip=""
        onPointerDown={(e) => e.stopPropagation()}
        onClick={props.open}
        aria-label={'Open piano roll · ' + props.track.name}
      >
        <Piano size={14} />
        Piano roll
      </button>
    );
  }
  return <NoteClip {...props} selected={selected} recording={recording} />;
});

function NoteClip({
  track,
  scale,
  origin,
  width,
  open,
  recording,
  selected,
}: LaneProps & { selected: boolean; recording: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [button, size] = useSize<HTMLButtonElement>();
  const move = useRef<Move>(null);
  const [offset, setOffset] = useState(0);
  const notes = useConsole((s) => performedNotes(track, s.project));
  const bounds = useMemo(() => noteBounds(notes), [notes]);
  // Index by the last sounding note, including overlapping sustains. Only
  // examine the visible phrase when scrolling a densely recorded take.
  const index = useMemo(() => {
    const sorted = noteSummary(notes).ordered ? notes : [...notes].sort((a, b) => a.start - b.start);
    const through = new Float64Array(notes.length);
    let end = 0;
    for (let i = 0; i < sorted.length; i++) {
      const n = sorted[i];
      through[i] = end = Math.max(end, n.start + n.duration);
    }
    return { sorted, through };
  }, [notes]);
  const take = usePerformance((s) => (recording ? s.recording : undefined));
  const revision = usePerformance((s) => (recording ? s.revision : 0));
  const now = useTransport((s) => (recording ? s.seconds : 0));
  const extent = useMemo(() => {
    let { first, end, low, high } = bounds;
    if (take)
      for (const note of take.notes) {
        first = Math.min(first, note.start);
        end = Math.max(end, note.end ?? note.start);
        low = Math.min(low, note.pitch);
        high = Math.max(high, note.pitch);
      }
    return { first, end, low, high };
  }, [bounds, revision, take]);
  const first = Math.min(extent.first, recording ? now : maxTime) + offset;
  const end = Math.max(extent.end, now) + offset;
  const x = Math.max(first * scale, origin * scale - 20);
  const stop = Math.min(
    Math.max(end * scale, x < first * scale + 1 ? first * scale + 10 : 0),
    origin * scale + width + 20,
  );
  const visible = stop > x;
  useLayoutEffect(() => {
    if (!visible || !size.height) return;
    const canvas = ref.current;
    const dpr = Math.min(devicePixelRatio || 1, 2);
    // Derive x and width from the same timeline revision. ResizeObserver
    // can still be reporting the previous window for the current frame.
    const w = Math.max(1, stop - x - 2),
      h = size.height;
    if (canvas.width !== Math.round(w * dpr)) canvas.width = Math.round(w * dpr);
    if (canvas.height !== Math.round(h * dpr)) canvas.height = Math.round(h * dpr);
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const step = Math.min(7, (h - 4) / (1 + extent.high - extent.low));
    const center = (extent.low + extent.high) * 0.5;
    function draw(start: number, end: number, pitch: number, velocity: number) {
      const left = (start + offset) * scale - x;
      const right = (end + offset) * scale - x;
      if (left > w || right < 0) return;
      ctx.globalAlpha = 0.4 + (0.6 * velocity) / 127;
      ctx.fillRect(
        left,
        (h - step) / 2 + (center - pitch) * step,
        Math.max(2, right - left - 1),
        Math.max(1, step * 0.88),
      );
    }
    ctx.fillStyle = track.color;
    let low = 0, high = index.sorted.length;
    const from = (x - 2) / scale - offset;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (index.through[mid] < from) low = mid + 1;
      else high = mid;
    }
    for (let i = low; i < index.sorted.length; i++) {
      const n = index.sorted[i];
      if (n.start > stop / scale - offset) break;
      draw(n.start, n.start + n.duration, n.pitch, n.velocity);
    }
    if (take) {
      ctx.fillStyle = '#bc282b';
      for (const n of take.notes) draw(n.start, n.end ?? now, n.pitch, n.velocity);
    }
  }, [visible, extent, now, offset, index, track.color, take, x, stop, scale, size.height]);
  function begin(e: PointerEvent<HTMLButtonElement>) {
    if (e.button !== 0 || !e.isPrimary || move.current || recording) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    move.current = { pointer: e.pointerId, x: e.clientX, y: e.clientY, moved: false, offset: 0 };
  }
  function drag(e: PointerEvent<HTMLButtonElement>) {
    const m = move.current;
    if (!m || m.pointer !== e.pointerId) return;
    if (!m.moved && Math.hypot(e.clientX - m.x, e.clientY - m.y) < 4) return;
    m.moved = true;
    const start = snapped(bounds.first + (e.clientX - m.x) / scale, session().project, e.shiftKey);
    m.offset = clamp(start - bounds.first, -bounds.first, maxTime - bounds.end);
    setOffset(m.offset);
  }
  function endMove(e: PointerEvent<HTMLButtonElement>) {
    const m = move.current;
    if (!m || m.pointer !== e.pointerId) return;
    move.current = null;
    setOffset(0);
    if (e.type !== 'pointerup') return;
    if (!m.moved) {
      open();
      return;
    }
    if (m.offset && !recording) {
      const project = session().project;
      const current = project.tracks.find((t) => t.id === track.id);
      if (current?.instrument && performedNotes(current, project) === notes) {
        change(track.id, shiftPerformance(current, m.offset, project), 'Move MIDI clip');
        setSession({ track: track.id, selected: [] });
      }
    }
  }
  return (
    <button
      ref={button}
      data-midi-clip=""
      type="button"
      className={'audio-clip midi-clip' + (selected ? ' selected' : '')}
      style={
        {
          left: x,
          width: Math.max(1, stop - x),
          visibility: visible ? 'visible' : 'hidden',
          '--clip-color': recording ? '#bc282b' : track.color,
        } as CSSProperties
      }
      aria-label={'MIDI clip · ' + track.name}
      title={instrumentName(track.instrument) + ' · Drag to move · Tap for piano roll'}
      onPointerDown={begin}
      onPointerMove={drag}
      onPointerUp={endMove}
      onPointerCancel={endMove}
      onLostPointerCapture={endMove}
      onClick={(e) => {
        e.stopPropagation();
        if (e.detail === 0) open();
      }}
    >
      <canvas ref={ref} />
    </button>
  );
}
