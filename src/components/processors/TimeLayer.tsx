import { create } from 'zustand';
import { useAppStore, type AppState } from '../../store';
import { selectionSpans } from '../../lib/dsp/playbackLoop';
import { displayXToWorldX, worldXToDisplayX, type NormalizedPoint } from '../../lib/spectrogramView';
import { mapTime, type Pitch, type Point, type Stretch } from '../../lib/processors/warp';
import type { PlotProps } from '../EditorLayers';

type Edit = Pitch | Stretch;
type Drag = {
  effect: Edit;
  points: Point[];
  index: number;
  first: Point;
  last: Point;
  start: number;
  span: number;
  draw: boolean;
  added: boolean;
  moved: boolean;
  width: number;
};
type Interaction = { selected: number; draw: boolean; selectRange: boolean; drag: Drag | null };
const initial: Interaction = { selected: 0, draw: false, selectRange: false, drag: null };
export const useTimeline = create<Interaction>(() => initial);
let lastTap: { effect: Edit; index: number; time: number } | undefined;
export const resetTimeline = () => {
  lastTap = undefined;
  useTimeline.setState(initial);
};
export const currentTool = (s: AppState) =>
  s.processorPanel === 'pitch' || s.processorPanel === 'stretch' ? s.processorPanel : null;
const clamp = (n: number, min = 0, max = 1) => Math.min(max, Math.max(min, n));
const offsetAt = (y: number) => Math.round(clamp(((0.5 - y) * 24) / 0.84, -12, 12) * 100) / 100;
const yAt = (semitones: number) => 0.5 - (semitones * 0.84) / 24;
const timeline = (effect: Edit) => (effect.kind === 'pitch' ? effect.line : effect.pins);

function bounds(effect: Edit, length: number, regions: AppState['selections']) {
  if (effect.kind === 'pitch' || effect.range < 0) return { start: 0, span: 1 };
  const s = regions.length && selectionSpans(regions, length)[effect.range];
  if (!s) return null;
  const monitor = useAppStore.getState().monitor;
  const size = s.end-s.start;
  const output = monitor?.kind==='rendered' && monitor.listen && monitor.effect.kind==='stretch'
    ? Math.round(size*effect.percent/100) : size;
  return {start:s.start/(length+output-size),span:output/(length+output-size)};
}
export function editPoint(effect: Edit, index: number, x: number, y: number, points = timeline(effect)) {
  const prev = points[index - 1],
    next = points[index + 1],
    p = points[index];
  if (!p) return points;
  const interior = !!prev && !!next;
  if (interior && effect.kind === 'stretch') {
    // Both adjacent intervals must remain within the renderer's 1/8–8x range.
    const left = (p.x - prev.x) * 100 / effect.percent;
    const right = (next.x - p.x) * 100 / effect.percent;
    const min = Math.max(prev.y + left / 8, next.y - right * 8);
    const max = Math.min(next.y - right / 8, prev.y + left * 8);
    if (min <= max) y = clamp(y, min, max);
  }
  const edited =
    effect.kind === 'pitch'
      ? { x: interior ? clamp(x, prev.x + 0.000001, next.x - 0.000001) : p.x, y }
      : { x: p.x, y: interior ? clamp(y, prev.y + 0.000001, next.y - 0.000001) : p.y };
  return points.map((old, i) => (i === index ? edited : old));
}
export function setPoints(effect: Edit, points: Point[], selected: number) {
  useTimeline.setState({ drag: null, selected });
  useAppStore
    .getState()
    .setEffect(effect.kind === 'pitch' ? { ...effect, line: points } : { ...effect, pins: points });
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
  const { draw, selectRange } = useTimeline.getState();
  if (!tool || selectRange || p.y * height >= height - 17) return false;
  const effect = s.trackTools[tool];
  if (effect.kind === 'pitch' && !effect.automate) return false;
  const range = bounds(effect, s.audioHistory[s.currentHistoryIndex].audioBuffer.length, s.selections);
  if (!range) return false;
  const view = s.spectrogramView;
  const x = (displayXToWorldX(p.x, view) - range.start) / range.span;
  if (x < 0 || x > 1) return false;
  const pixelWidth = (width * range.span) / (view.endX - view.startX);
  const pitch = tool === 'pitch',
    freehand = pitch && draw;
  const points = timeline(effect).slice();
  // Hit testing is measured in screen pixels, independent of zoom or file length.
  let index = -1,
    nearest = 18;
  if (!freehand)
    points.forEach((q, i) => {
      const distance = pitch
        ? Math.hypot((q.x - x) * pixelWidth, (yAt(q.y) - p.y) * height)
        : Math.min(Math.abs(q.y - x), Math.abs(q.x - x)) * pixelWidth;
      if (distance < nearest) {
        nearest = distance;
        index = i;
      }
    });
  const added = index < 0;
  if (added) {
    const y = pitch ? offsetAt(p.y) : mapTime(points, x);
    index = points.findIndex((q) => q.x >= x);
    if (index < 0) index = points.length - 1;
    if (index > 0 && x - points[index - 1].x < 0.00001) index--;
    if (Math.abs(points[index].x - x) < 0.00001) {
      if (pitch) points[index] = { ...points[index], y };
    } else points.splice(index, 0, { x, y });
  }
  const first = { x, y: p.y };
  const drag = {
    effect,
    points,
    index,
    first,
    last: first,
    ...range,
    draw: freehand,
    added,
    moved: false,
    width: pixelWidth,
  };
  useTimeline.setState({ drag });
  return true;
}

export function moveTimeEdit(p: NormalizedPoint) {
  const drag = useTimeline.getState().drag;
  if (!drag) return;
  const { effect, first, last, width } = drag;
  const x = clamp((displayXToWorldX(p.x, useAppStore.getState().spectrogramView) - drag.start) / drag.span);
  if (x === last.x && p.y === last.y) return;
  let { points, index } = drag;
  if (drag.draw) {
    const left = Math.min(x, last.x),
      right = Math.max(x, last.x);
    const spacing = Math.min(0.01, 4 / width);
    // Replace only the part of the envelope crossed by this stroke.
    const item = { x: x < spacing ? 0 : x > 1 - spacing ? 1 : x, y: offsetAt(p.y) };
    points = points.filter((q) => (q.x <= left || q.x >= right) && Math.abs(q.x - item.x) >= spacing);
    index = points.findIndex((q) => q.x > item.x);
    if (index < 0) index = points.length;
    points.splice(index, 0, item);
  } else {
    const original = timeline(effect)[index];
    const dest = drag.added ? x : original.y + x - first.x;
    points = editPoint(effect, index, x, effect.kind === 'pitch' ? offsetAt(p.y) : dest, points);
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
    setPoints(effect, editPoint(effect, index, x, effect.kind === 'pitch' ? 0 : x), index);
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
  const selections = useAppStore((s) => s.selections);
  const { drag, selected, selectRange } = useTimeline();
  const { width: w, height: h } = size;
  if (!effect || !w || !h || selectRange || (effect.kind === 'pitch' && !effect.automate)) return null;
  const range = bounds(effect, audio.audioBuffer.length, selections);
  if (!range) return null;
  const { start, span } = range;
  const x = (t: number) => worldXToDisplayX(start + t * span, view) * w;
  const points = drag?.points ?? timeline(effect);
  const index = drag?.index ?? selected,
    active = points[index];
  const y = (n: number) => h * yAt(n);
  const pitch = effect.kind === 'pitch';
  const stroke = '#007359';
  const focus = active ? x(pitch ? active.x : active.y) : -1;
  const original=effect.kind==='stretch' && effect.range>=0?selectionSpans(selections,audio.audioBuffer.length)[effect.range]:null;
  const at = (fraction:number)=>original?(original.start+fraction*(original.end-original.start))/audio.sampleRate:audio.duration*fraction;
  const label = !active
    ? ''
    : pitch
      ? at(active.x).toFixed(2) + ' s · ' + (active.y > 0 ? '+' : '') + active.y.toFixed(2) + ' st'
      : at(active.x).toFixed(2) + ' → ' + at((active.y * effect.percent) / 100).toFixed(2) + ' s';
  return (
    <div
      className="time-layer"
      role="img"
      aria-label={pitch ? 'Pitch automation on timeline' : 'Stretch pins on timeline'}
    >
      <svg width={w} height={h}>
        {pitch ? (
          <>
            {[-12, -6, 0, 6, 12].map((v) => (
              <g key={v}>
                <path d={'M0 ' + y(v) + 'H' + w} stroke={stroke} strokeDasharray="4 5" opacity=".55" />
                <rect x={w - 50} y={y(v) - 9} width="47" height="18" fill="#f3fffb" opacity=".96" rx="4" />
                <text textAnchor="middle" x={w - 26} y={y(v) + 4}>
                  {v > 0 ? '+' : ''}
                  {v} st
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
            <rect x="0" width={clamp(x(0), 0, w)} height={h} fill="#1c2435" opacity=".25" />
            <rect x={clamp(x(1), 0, w)} width={w - clamp(x(1), 0, w)} height={h} fill="#1c2435" opacity=".25" />
            {points.map((q, j) => {
              const a = x(q.x),
                b = x(q.y),
                locked = j === 0 || j === points.length - 1;
              if (Math.max(a, b) < 0 || Math.min(a, b) > w) return null;
              const color = j === index ? '#172e86' : stroke;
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
                  <path d={'M' + b + ' 0V' + h} stroke="white" strokeWidth="5" />
                  <path d={'M' + b + ' 0V' + h} stroke={color} strokeWidth="2.5" />
                  {!locked && (
                    <g transform={'translate(' + b + ' ' + h * 0.5 + ')'}>
                      <rect
                        x="-13"
                        y="-14"
                        width="26"
                        height="28"
                        fill={color}
                        rx="6"
                        stroke="white"
                        strokeWidth="2"
                      />
                      <text y="4" textAnchor="middle" style={{ fill: 'white' }}>
                        {j}
                      </text>
                    </g>
                  )}
                </g>
              );
            })}
          </>
        )}
      </svg>
      {focus >= 0 && focus <= w && (pitch || (index > 0 && index < points.length - 1)) && (
        <span
          style={{
            left: clamp(focus, Math.min(w / 2, 78), Math.max(w / 2, w - 78)),
            top: pitch ? clamp(y(active.y) + (y(active.y) < 45 ? 16 : -42), 6, h - 32) : Math.max(6, h * 0.5 - 50),
          }}
        >
          {label}
        </span>
      )}
    </div>
  );
}
