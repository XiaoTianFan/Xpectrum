import { create } from 'zustand';
import { useAppStore, type AppState } from '../../store';
import { displayXToWorldX, worldXToDisplayX, type NormalizedPoint } from '../../lib/spectrogramView';
import {
  mapTime,
  stretchFrames,
  timeline,
  withTimeline,
  type Pitch,
  type Point,
  type Stretch,
} from '../../lib/processors/warp';
import type { PlotProps } from '../EditorLayers';

type Edit = Pitch | Stretch;
type Drag = {
  effect: Edit;
  points: Point[];
  index: number;
  first: Point;
  last: Point;
  draw: boolean;
  added: boolean;
  moved: boolean;
  width: number;
  height: number;
};
type Interaction = { selected: number; draw: boolean; drag: Drag | null };
const initial: Interaction = { selected: 0, draw: false, drag: null };
export const useTimeline = create<Interaction>(() => initial);
let lastTap: { effect: Edit; index: number; time: number } | undefined;
export const resetTimeline = () => {
  lastTap = undefined;
  useTimeline.setState(initial);
};
export const currentTool = (s: AppState) =>
  s.processorPanel === 'pitch' || s.processorPanel === 'stretch' ? s.processorPanel : null;
const clamp = (n: number, min = 0, max = 1) => Math.min(max, Math.max(min, n));
const interval = (effect: Edit) => effect.kind === 'stretch' && effect.mode === 'interval';
// Leave space for the seek ruler below the lowest handle on short phones.
const halfHeight = (height: number) => clamp(0.5 - 27 / height, 0.27, 0.42);
const offsetAt = (effect: Edit, y: number, height: number) => {
  const offset = clamp((0.5 - y) / halfHeight(height), -1, 1);
  return effect.kind === 'pitch' ? Math.round(offset * 1200) / 100 : Math.log2(Math.round(1000 * 2 ** offset) / 1000);
};
const yAt = (effect: Edit, value: number, height: number) =>
  0.5 - halfHeight(height) * (effect.kind === 'pitch' ? value / 12 : value);
export const localPercent = (y: number) => Number((100 * 2 ** y).toFixed(1));

export function setStretchMode(effect: Stretch, mode: Stretch['mode']) {
  if (effect.mode === mode) return;
  resetTimeline();
  useAppStore.getState().setEffect({ ...effect, mode });
}

export function editPoint(effect: Edit, index: number, x: number, y: number, points = timeline(effect)) {
  const prev = points[index - 1],
    next = points[index + 1],
    p = points[index];
  if (!p) return points;
  const interior = !!prev && !!next;
  if (interior && effect.kind === 'stretch' && effect.mode === 'interval') {
    // Both adjacent intervals must remain within the renderer's 1/8–8x range.
    const left = ((p.x - prev.x) * 100) / effect.percent;
    const right = ((next.x - p.x) * 100) / effect.percent;
    const min = Math.max(prev.y + left / 8, next.y - right * 8);
    const max = Math.min(next.y - right / 8, prev.y + left * 8);
    if (min <= max) y = clamp(y, min, max);
  }
  const edited = !interval(effect)
    ? { x: interior ? clamp(x, prev.x + 0.000001, next.x - 0.000001) : p.x, y }
    : { x: p.x, y: interior ? clamp(y, prev.y + 0.000001, next.y - 0.000001) : p.y };
  return points.map((old, i) => (i === index ? edited : old));
}
export function setPoints(effect: Edit, points: Point[], selected: number) {
  useTimeline.setState({ drag: null, selected });
  useAppStore.getState().setEffect(withTimeline(effect, points));
}

export function deletePoint() {
  const state = useAppStore.getState(),
    tool = currentTool(state);
  if (!tool || state.isProcessing) return;
  const effect = state.trackTools[tool],
    points = timeline(effect),
    index = useTimeline.getState().selected;
  if (index > 0 && index < points.length - 1)
    setPoints(
      effect,
      points.filter((_, i) => i !== index),
      index - 1,
    );
}

// The editor owns pointer capture. Keep drafts separate from DSP settings
// until pointer-up, so a second finger can turn a draft into a pinch without
// invalidating an already prepared audio preview.
export function beginTimeEdit(p: NormalizedPoint, width: number, height: number) {
  const s = useAppStore.getState(),
    tool = currentTool(s);
  const { draw } = useTimeline.getState();
  if (!tool || p.y * height >= height - 17) return false;
  const effect = s.trackTools[tool];
  if (effect.kind === 'pitch' && !effect.automate) return false;
  const view = s.spectrogramView;
  const x = displayXToWorldX(p.x, view);
  const pixelWidth = width / (view.endX - view.startX);
  const envelope = !interval(effect),
    freehand = envelope && draw;
  const points = timeline(effect).slice();
  // Hit testing is measured in screen pixels, independent of zoom or file length.
  let index = -1,
    nearest = 18;
  if (!freehand)
    points.forEach((q, i) => {
      const distance = envelope
        ? Math.hypot((q.x - x) * pixelWidth, (yAt(effect, q.y, height) - p.y) * height)
        : Math.min(Math.abs(q.y - x), Math.abs(q.x - x)) * pixelWidth;
      if (distance < nearest) {
        nearest = distance;
        index = i;
      }
    });
  const added = index < 0;
  if (added) {
    const warped = !envelope && s.monitor?.kind === 'rendered' && s.monitor.listen && s.monitor.effect === effect;
    const source = warped ? mapTime(points, x, true) : x;
    const y = envelope ? offsetAt(effect, p.y, height) : warped ? x : mapTime(points, x);
    index = points.findIndex((q) => q.x >= source);
    if (index < 0) index = points.length - 1;
    if (index > 0 && source - points[index - 1].x < 0.00001) index--;
    if (Math.abs(points[index].x - source) < 0.00001) {
      if (envelope) points[index] = { ...points[index], y };
    } else points.splice(index, 0, { x: source, y });
  }
  const first = { x, y: p.y };
  const drag = {
    effect,
    points,
    index,
    first,
    last: first,
    draw: freehand,
    added,
    moved: false,
    width: pixelWidth,
    height,
  };
  useTimeline.setState({ drag });
  return true;
}

export function moveTimeEdit(p: NormalizedPoint) {
  const drag = useTimeline.getState().drag;
  if (!drag) return;
  const { effect, first, last, width, height } = drag;
  const x = clamp(displayXToWorldX(p.x, useAppStore.getState().spectrogramView));
  if (x === last.x && p.y === last.y) return;
  let { points, index } = drag;
  if (drag.draw) {
    const left = Math.min(x, last.x),
      right = Math.max(x, last.x);
    const spacing = Math.min(0.01, 4 / width);
    // Replace only the part of the envelope crossed by this stroke.
    const item = { x: x < spacing ? 0 : x > 1 - spacing ? 1 : x, y: offsetAt(effect, p.y, height) };
    points = points.filter((q) => (q.x <= left || q.x >= right) && Math.abs(q.x - item.x) >= spacing);
    index = points.findIndex((q) => q.x > item.x);
    if (index < 0) index = points.length;
    points.splice(index, 0, item);
  } else {
    const original = timeline(effect)[index];
    const dest = drag.added ? x : original.y + x - first.x;
    points = editPoint(effect, index, x, interval(effect) ? dest : offsetAt(effect, p.y, height), points);
  }
  useTimeline.setState({ drag: { ...drag, points, index, last: { x, y: p.y }, moved: true } });
}
export function commitTimeEdit() {
  const drag = useTimeline.getState().drag;
  if (!drag) return;
  const { index, effect, points, added, moved } = drag;
  const s = useAppStore.getState();
  if (s.trackTools[effect.kind] !== effect || currentTool(s) !== effect.kind || s.isProcessing) {
    cancelTimeEdit();
    return;
  }
  const previous = lastTap;
  lastTap = undefined;
  if (added || moved) setPoints(effect, points, index);
  else if (previous?.effect === effect && previous.index === index && performance.now() - previous.time < 400) {
    const x = points[index].x;
    setPoints(effect, editPoint(effect, index, x, interval(effect) ? x : 0), index);
  } else {
    lastTap = { effect, index, time: performance.now() };
    useTimeline.setState({ selected: index, drag: null });
  }
}
export function cancelTimeEdit() {
  if (useTimeline.getState().drag) {
    lastTap = undefined;
    useTimeline.setState({ drag: null });
  }
}

export function TimeLayer({ audio, view, size }: PlotProps) {
  const tool = useAppStore(currentTool);
  const effect = useAppStore((s) => (tool ? s.trackTools[tool] : null));
  const { drag, selected } = useTimeline();
  const { width: w, height: h } = size;
  if (!effect || !w || !h || (effect.kind === 'pitch' && !effect.automate)) return null;
  const x = (t: number) => worldXToDisplayX(t, view) * w;
  const points = drag?.effect === effect ? drag.points : timeline(effect);
  const index = drag?.index ?? selected,
    active = points[index];
  const y = (n: number) => h * yAt(effect, n, h);
  const pitch = effect.kind === 'pitch';
  const envelope = !interval(effect);
  const ticks = pitch
    ? h < 155
      ? [-12, 0, 12]
      : [-12, -6, 0, 6, 12]
    : h < 155
      ? [-1, 0, 1]
      : [0.5, 0.75, 1, 1.5, 2].map(Math.log2);
  const stroke = '#007359';
  // Vocal matches can have several pins per syllable. Keep every pin
  // selectable, reserving space for the selected label when zoomed out.
  const handles: { j: number; b: number; box: number; color: string }[] = [];
  let lastLabel = -Infinity,
    lastLine = -Infinity;
  const focus = active ? x(envelope ? active.x : active.y) : -1;
  const duration = pitch
    ? audio.duration
    : stretchFrames({ ...effect, curve: points }, audio.audioBuffer.length) / audio.sampleRate;
  const label = !active
    ? ''
    : pitch
      ? (active.x * duration).toFixed(2) + ' s · ' + (active.y > 0 ? '+' : '') + active.y.toFixed(2) + ' st'
      : envelope
        ? (active.x * duration).toFixed(2) + ' s · ' + localPercent(active.y) + '%'
        : (active.x * audio.duration).toFixed(2) + ' → ' + (active.y * duration).toFixed(2) + ' s';
  return (
    <div
      className="time-layer"
      role="img"
      aria-label={
        pitch ? 'Pitch automation on timeline' : envelope ? 'Stretch curve on timeline' : 'Stretch pins on timeline'
      }
    >
      <svg width={w} height={h}>
        {envelope ? (
          <>
            {ticks.map((v) => (
              <g key={v}>
                <path d={'M0 ' + y(v) + 'H' + w} stroke={stroke} strokeDasharray="4 5" opacity=".55" />
                <rect x={w - 50} y={y(v) - 9} width="47" height="18" fill="#f3fffb" opacity=".96" rx="4" />
                <text textAnchor="middle" x={w - 26} y={y(v) + 4}>
                  {pitch ? (v > 0 ? '+' : '') + v + ' st' : localPercent(v) + '%'}
                </text>
              </g>
            ))}
            {['#fff', stroke].map((color, j) => (
              <polyline
                key={color}
                fill="none"
                strokeLinejoin="round"
                stroke={color}
                strokeWidth={j ? 2.7 : 5.8}
                points={points.map((q) => x(q.x) + ',' + y(q.y)).join(' ')}
              />
            ))}
            {points.map(
              (q, j) =>
                x(q.x) >= 0 &&
                x(q.x) <= w &&
                (points.length < 50 || j === index || j === 0 || j === points.length - 1) && (
                  <circle
                    key={j}
                    cx={x(q.x)}
                    cy={y(q.y)}
                    r={j === index ? 8 : 5.5}
                    fill={j === index ? '#172e86' : stroke}
                    stroke="white"
                    strokeWidth="2"
                  />
                ),
            )}
          </>
        ) : (
          <>
            {points.map((q, j) => {
              const a = x(q.x),
                b = x(q.y),
                locked = j === 0 || j === points.length - 1;
              if (Math.max(a, b) < 0 || Math.min(a, b) > w) return null;
              const chosen = j === index;
              const box = j >= 1000 ? 42 : j >= 100 ? 34 : 26;
              const labelled = chosen || (!locked && b - lastLabel > box + 5 && Math.abs(b - focus) > box + 5);
              if (labelled) lastLabel = b;
              const sparse = chosen || locked || Math.abs(b - a) > 2 || (b - lastLine > 3 && Math.abs(b - focus) > 3);
              if (!sparse) return null;
              lastLine = b;
              const color = chosen ? '#172e86' : stroke;
              if (!locked && labelled) handles.push({ j, b, box, color });
              const arrow = Math.sign(b - a);
              const d = 'M' + a + ' 0V' + h;
              return (
                <g key={j} data-pin={j}>
                  {Math.abs(b - a) > 2 && (
                    <>
                      <path d={d} stroke="white" strokeWidth="3" />
                      <path d={d} stroke="#36312f" strokeDasharray="5 4" strokeWidth="1.6" />
                      <path d={'M' + a + ' ' + h * 0.42 + 'H' + b} stroke="white" strokeWidth="5" />
                      <path d={'M' + a + ' ' + h * 0.42 + 'H' + b} stroke={color} strokeWidth="2" />
                      <path d={'M' + b + ' ' + h * 0.42 + 'l' + -8 * arrow + ' -5v10Z'} fill={color} />
                    </>
                  )}
                  <path d={'M' + b + ' 0V' + h} stroke="white" strokeWidth={labelled ? 5 : 2} />
                  <path d={'M' + b + ' 0V' + h} stroke={color} strokeWidth={labelled ? 2.5 : 1} />
                  {!locked && !labelled && <circle cx={b} cy={h * 0.5} r="2.5" fill={color} />}
                </g>
              );
            })}
            {handles.map(({ j, b, box, color }) => (
              <g key={j} transform={'translate(' + b + ' ' + h * 0.5 + ')'}>
                <rect x={-box / 2} y="-14" width={box} height="28" fill={color} rx="6" stroke="white" strokeWidth="2" />
                <text y="4" textAnchor="middle" style={{ fill: 'white', fontSize: 11 }}>
                  {j}
                </text>
              </g>
            ))}
          </>
        )}
      </svg>
      {focus >= 0 && focus <= w && (envelope || (index > 0 && index < points.length - 1)) && (
        <span
          style={{
            left: clamp(focus, Math.min(w / 2, 78), Math.max(w / 2, w - 78)),
            top: envelope ? clamp(y(active.y) + (y(active.y) < 45 ? 16 : -42), 6, h - 32) : Math.max(6, h * 0.5 - 50),
          }}
        >
          {label}
        </span>
      )}
    </div>
  );
}
