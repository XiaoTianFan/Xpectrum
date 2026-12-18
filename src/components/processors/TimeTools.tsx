import { createPortal } from 'react-dom';
import { useEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { ArrowUpRight, Pause, Play, SkipBack, X } from 'lucide-react';
import { useAppStore } from '../../store';
import { toggleAudioPlayback, seekPlaybackToProgress } from '../../lib/useAudioPlayback';
import { selectionSpans } from '../../lib/dsp/playbackLoop';
import type { PcmAudio } from '../../lib/dsp/pcm';
import { flat, mapTime, straight, type Pitch, type Point, type Stretch } from '../../lib/processors/warp';
import { Slider } from './Controls';

type Edit = Pitch | Stretch;
type Props = { value: Edit; audio: PcmAudio; actions: ReactNode; busy: boolean };
const clamp = (v: number, a = 0, b = 1) => Math.max(a, Math.min(b, v));
const round = (v: number) => Math.round(v * 100) / 100;
function Wave({
  audio,
  start,
  end,
  points,
  y,
  h,
}: {
  audio: PcmAudio;
  start: number;
  end: number;
  points?: Point[];
  y: number;
  h: number;
}) {
  const values = useMemo(() => {
    const n = 640,
      peaks = new Float32Array(n),
      size = (end - start) / n;
    const scratch = new Float32Array(Math.ceil(size) + 1);
    let max = 0.001;
    for (let i = 0; i < n; i++) {
      const offset = Math.floor(start + size * i),
        len = Math.min(end - offset, scratch.length);
      audio.copyTo(scratch, 0, 0, offset, len);
      for (let j = 0; j < len; j++) peaks[i] = Math.max(peaks[i], Math.abs(scratch[j]));
      max = Math.max(max, peaks[i]);
    }
    return peaks.map((x) => x / max);
  }, [start, end, audio]);
  const path = Array.from({ length: 1281 }, (_, j) => {
    const x = j <= 640 ? j / 640 : (1280 - j) / 640;
    const index = clamp(Math.floor(mapTime(points, x, true) * 640), 0, 639);
    return (j ? 'L' : 'M') + x * 640 + ' ' + (y + (j <= 640 ? -1 : 1) * values[index] * h).toFixed(1);
  }).join('');
  return <path d={path + 'Z'} fill="#dd6436" opacity=".58" />;
}

export function TimeTools({ value: v, audio, actions, busy }: Props) {
  const selections = useAppStore((s) => s.selections);
  const [expanded, open] = useState(false);
  const spans = selections.length ? selectionSpans(selections, audio.length) : [];
  const span = v.kind === 'stretch' && v.range >= 0 ? spans[v.range] : { start: 0, end: audio.length };
  const rate = audio.sampleRate;
  const set = useAppStore.getState().setEffect;
  const controls =
    v.kind === 'pitch' ? (
      <>
        <Slider
          name="Semitones"
          min={-24}
          max={24}
          value={v.semitones}
          change={(semitones) => set({ ...v, semitones })}
        />
        <Slider
          name="Cents"
          unit="ct"
          min={-100}
          max={100}
          value={v.cents}
          change={(cents) => set({ ...v, cents })}
        />
        <label className="gate-check">
          <input type="checkbox" checked={v.automate} onChange={(e) => set({ ...v, automate: e.target.checked })} />
          Pitch automation
        </label>
      </>
    ) : (
      <>
        {!expanded && (
          <label className="time-range">
            Range
            <select
              value={span ? v.range : ''}
              onChange={(e) => set({ ...v, range: Number(e.target.value), pins: straight() })}
            >
              {!span && (
                <option value="" disabled>
                  Choose a range
                </option>
              )}
              <option value={-1}>Whole track</option>
              {spans.map(({ start, end }, i) => (
                <option key={i} value={i}>
                  Selection {i + 1} · {(start / rate).toFixed(2)}–{(end / rate).toFixed(2)} s
                </option>
              ))}
            </select>
          </label>
        )}
        {!spans.length && !expanded && <p>Select a range in the editor to stretch just that part.</p>}
        <Slider
          name="Duration"
          unit="%"
          min={25}
          max={400}
          step={0.1}
          value={v.percent}
          change={(percent) => set({ ...v, percent })}
        />
        {span && (
          <div className="gate-stats">
            <span>{((span.end - span.start) / rate).toFixed(2)} s</span>
            <span>→ {(((span.end - span.start) * v.percent) / 100 / rate).toFixed(2)} s</span>
          </div>
        )}
        <label className="gate-check">
          <input type="checkbox" checked={v.preserve} onChange={(e) => set({ ...v, preserve: e.target.checked })} />
          Preserve pitch
        </label>
        {v.preserve ? (
          <>
            <div className="fx-segment">
              {(['music', 'rhythm'] as const).map((algorithm) => (
                <button
                  key={algorithm}
                  aria-pressed={v.algorithm === algorithm}
                  onClick={() => set({ ...v, algorithm })}
                >
                  {algorithm === 'music' ? 'Music' : 'Rhythm'}
                </button>
              ))}
            </div>
            <p>
              {v.algorithm === 'music'
                ? 'Spectral processing for voices and sustained notes.'
                : 'Short waveform overlaps for drums and attacks.'}
            </p>
          </>
        ) : (
          <p>Varispeed links pitch to the speed of each interval.</p>
        )}
      </>
    );
  if (expanded && span)
    return <CurveEditor {...{ value: v, audio, actions, busy, controls, ...span }} close={() => open(false)} />;
  const pitch = v.kind === 'pitch';
  return (
    <>
      <fieldset disabled={busy}>
        {controls}
        <button
          className="curve-open"
          disabled={!span}
          onClick={() => {
            if (v.kind === 'pitch' && !v.automate) set({ ...v, automate: true });
            open(true);
          }}
        >
          {pitch ? 'Draw pitch automation' : 'Edit stretch pins'}
          <ArrowUpRight size={16} />
        </button>
        <p>
          {pitch
            ? 'Automation adds to the whole-track shift.'
            : 'Drag pins to change local timing. Playback speed stays independent.'}
        </p>
      </fieldset>
      {actions}
    </>
  );
}

function CurveEditor({
  value: v,
  audio,
  start,
  end,
  actions,
  controls,
  busy,
  close,
}: Props & {
  start: number;
  end: number;
  controls: ReactNode;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const drag = useRef<{ index: number; last: Point }>(null);
  const playing = useAppStore((s) => s.isPlaying);
  const [selected, choose] = useState(0);
  const [draw, toggleDraw] = useState(false);
  const line = useRef<SVGLineElement>(null);
  const outputLine = useRef<SVGLineElement>(null);
  const graph = useRef<SVGSVGElement>(null);
  const [aspect, setAspect] = useState(1);
  const pitch = v.kind === 'pitch',
    name = pitch ? 'Pitch automation' : 'Stretch pins';
  const points = pitch ? v.line : v.pins;
  const index = clamp(selected, 0, points.length - 1),
    point = points[index];
  const time = (end - start) / audio.sampleRate;
  const output = pitch ? time : (time * v.percent) / 100;
  const interior = index > 0 && index < points.length - 1;
  const set = (points: Point[]) =>
    useAppStore.getState().setEffect(pitch ? { ...v, automate: true, line: points } : { ...v, pins: points });
  useEffect(() => {
    dialog.current.showModal();
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      if (width) setAspect((640 * height) / (200 * width));
    });
    observer.observe(graph.current);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const cursor = () => {
      const fraction = useAppStore.getState().playheadProgress / 100;
      const x = (640 * (fraction * audio.length - start)) / (end - start);
      line.current?.setAttribute('transform', 'translate(' + x + ' 0)');
      outputLine.current?.setAttribute('transform', 'translate(' + 640 * mapTime(points, x / 640) + ' 0)');
    };
    cursor();
    return useAppStore.subscribe(cursor);
  }, [audio, start, end, points]);
  function pos(e: PointerEvent<SVGSVGElement>) {
    const b = e.currentTarget.getBoundingClientRect();
    return { x: clamp((e.clientX - b.left) / b.width), y: clamp((e.clientY - b.top) / b.height) };
  }
  const pitchAt = (y: number) => round(clamp(((100 - 200 * y) * 12) / 84, -12, 12));
  const u = (p: Point) => 640 * (pitch ? p.x : p.y);
  const w = (p: Point) => (pitch ? 100 - p.y * 7 : 149);
  function change(i: number, x: number, y: number) {
    const inside = i > 0 && i < points.length - 1;
    const prev = points[i - 1],
      next = points[i + 1];
    const adjusted = pitch
      ? {
          x: inside ? clamp(x, prev.x + 0.0001, next.x - 0.0001) : points[i].x,
          y,
        }
      : { x: points[i].x, y: inside ? clamp(y, prev.y + 0.0001, next.y - 0.0001) : points[i].y };
    set(points.map((p, j) => (i === j ? adjusted : p)));
  }
  function stroke(p: Point, previous: Point) {
    const left = Math.min(p.x, previous.x),
      right = Math.max(p.x, previous.x);
    const line = points.filter((q) => (q.x <= left || q.x >= right) && Math.abs(q.x - p.x) > 0.006);
    const item = { x: p.x < 0.006 ? 0 : p.x > 0.994 ? 1 : p.x, y: pitchAt(p.y) };
    line.push(item);
    line.sort((a, b) => a.x - b.x);
    if (line[0].x !== 0) line.unshift(points[0]);
    if (line.at(-1).x !== 1) line.push(points.at(-1));
    choose(line.indexOf(item));
    set(line);
  }
  function down(e: PointerEvent<SVGSVGElement>) {
    if (!e.isPrimary || busy) return;
    const p = pos(e);
    e.currentTarget.setPointerCapture(e.pointerId);
    if (pitch && draw) {
      drag.current = { index: -1, last: p };
      stroke(p, p);
      return;
    }
    const radius = 16 / e.currentTarget.clientWidth;
    const hit = points.findIndex(
      (q) =>
        Math.abs((!pitch && p.y > 0.46 ? q.y : q.x) - p.x) < radius && (!pitch || Math.abs(w(q) / 200 - p.y) < 0.11),
    );
    if (hit >= 0) {
      choose(hit);
      drag.current = { index: hit, last: p };
      return;
    }
    if (points.length >= 192) return;
    const x = !pitch && p.y > 0.46 ? mapTime(points, p.x, true) : p.x;
    const y = pitch ? pitchAt(p.y) : mapTime(points, x);
    const i = points.findIndex((q) => q.x > x);
    if (i <= 0 || x - points[i - 1].x < 0.0005 || points[i].x - x < 0.0005) return;
    const next = points.slice();
    next.splice(i, 0, { x, y });
    choose(i);
    set(next);
    drag.current = { index: i, last: p };
  }
  function move(e: PointerEvent<SVGSVGElement>) {
    if (!drag.current || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
    const p = pos(e);
    if (drag.current.index < 0) stroke(p, drag.current.last);
    else change(drag.current.index, p.x, pitch ? pitchAt(p.y) : p.x);
    drag.current.last = p;
  }
  return createPortal(
    <div className="fx-tools eq-host">
      <dialog
        className="eq-dialog time-dialog"
        ref={dialog}
        aria-label={name}
        onCancel={(e) => {
          if (busy) e.preventDefault();
        }}
        onClose={close}
      >
        <div>
          <header>
            <h2>{name}</h2>
            <button
              className="fx-icon"
              aria-label="Jump to range start"
              disabled={busy}
              onClick={() => seekPlaybackToProgress((100 * start) / audio.length)}
            >
              <SkipBack size={17} />
            </button>
            <button
              className="fx-icon"
              disabled={busy}
              aria-label={playing ? 'Pause preview playback' : 'Play preview playback'}
              onClick={toggleAudioPlayback}
            >
              {playing ? <Pause size={18} /> : <Play size={18} />}
            </button>
            <button className="fx-icon" aria-label="Close curve editor" disabled={busy} onClick={close}>
              <X size={18} />
            </button>
          </header>
          <fieldset disabled={busy}>
            <p>
              {pitch
                ? 'Tap to add points or draw a line. The center is zero and each grid step is 3 semitones.'
                : 'Tap the source waveform to pin a sound. Drag its blue handle on the lower waveform to move it in time.'}
            </p>
            <div className="curve-meta">
              <span>{pitch ? '+12 st' : 'Source · ' + time.toFixed(2) + ' s'}</span>
              <span>{pitch ? time.toFixed(2) + ' s' : 'Result · ' + output.toFixed(2) + ' s'}</span>
            </div>
            <svg
              ref={graph}
              viewBox="0 0 640 200"
              preserveAspectRatio="none"
              className="time-plot"
              aria-label={name + ' graph'}
              onPointerDown={down}
              onPointerMove={move}
              onLostPointerCapture={() => {
                drag.current = null;
              }}
            >
              {Array.from({ length: 9 }, (_, j) => (
                <path
                  key={j}
                  d={'M' + 80 * j + ' 0v200' + (pitch ? ' M0 ' + (16 + 21 * j) + 'h640' : '')}
                  stroke={pitch && j === 4 ? '#aba7a1' : '#e6e2da'}
                />
              ))}
              <Wave {...{ audio, start, end }} y={pitch ? 100 : 50} h={pitch ? 77 : 37} />
              {!pitch && <Wave {...{ audio, start, end, points }} y={149} h={37} />}
              {pitch && (
                <polyline
                  fill="none"
                  stroke="#0035b3"
                  strokeWidth="2.5"
                  vectorEffect="non-scaling-stroke"
                  points={points.map((p) => u(p) + ',' + w(p)).join(' ')}
                />
              )}
              {points.map((q, j) => (
                <g key={j}>
                  {!pitch && (
                    <path
                      d={'M' + q.x * 640 + ' 12v77L' + u(q) + ' 113v75'}
                      stroke="#0035b3"
                      fill="none"
                      strokeWidth="2"
                    />
                  )}
                  <circle
                    transform={'translate(' + u(q) + ' 0) scale(' + aspect + ' 1)'}
                    cx={0}
                    cy={w(q)}
                    r={j === index ? 9 : 6}
                    stroke="white"
                    strokeWidth="2"
                    fill={j === index ? '#00856c' : '#0035b3'}
                  />
                </g>
              ))}
              <line ref={line} y2={pitch ? 200 : 94} stroke="#28231d" strokeWidth="1.8" />
              {!pitch && <line ref={outputLine} y1="106" y2="200" stroke="#28231d" strokeWidth="1.8" />}
            </svg>
            {pitch && (
              <div className="curve-meta">
                <span>−12 st</span>
                <span>Offset from base pitch</span>
              </div>
            )}
            <div className="fx-buttons">
              {pitch && (
                <button aria-pressed={draw} onClick={() => toggleDraw(!draw)}>
                  Freehand
                </button>
              )}
              <button
                disabled={!interior}
                onClick={() => {
                  choose(index - 1);
                  set(points.filter((_, i) => i !== index));
                }}
              >
                Delete {pitch ? 'point' : 'pin'}
              </button>
              <button
                onClick={() => {
                  choose(0);
                  set(pitch ? flat() : straight());
                }}
              >
                Reset {pitch ? 'line' : 'pins'}
              </button>
            </div>
            <div className="time-fields">
              <div>
                <div className="fx-label">
                  {pitch ? 'Point ' : 'Pin '}
                  {index + 1} · {(point.x * time).toFixed(3)} s
                </div>
                {pitch ? (
                  <Slider
                    name="Pitch offset"
                    unit="st"
                    min={-12}
                    max={12}
                    value={point.y}
                    step={0.01}
                    change={(y) => change(index, point.x, y)}
                  />
                ) : (
                  <Slider
                    name="Destination"
                    unit="s"
                    min={0}
                    max={output}
                    value={round(point.y * output)}
                    step={0.01}
                    disabled={!interior}
                    change={(y) => change(index, point.x, y / output)}
                  />
                )}
              </div>
              <div>{controls}</div>
            </div>
          </fieldset>
          {actions}
        </div>
      </dialog>
    </div>,
    document.body,
  );
}
