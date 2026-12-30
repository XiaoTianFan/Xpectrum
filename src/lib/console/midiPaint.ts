import { beatAt, timeAt as secondsAt, bpmAt, type Pulse } from './tempo';
import { blackKey, noteName, percussionName, type MidiNote } from './instrument';
import { clamp, maxTime } from './model';

export type RollView = { left: number; center: number; scale: number; row: number };
export type RollLayout = RollView & {
  width: number;
  height: number;
  keys: number;
  ruler: number;
  bottom: number;
  right: number;
  top: number;
  drums: boolean;
  beat: number;
  clock: Pulse;
  beats: number;
  snap: number;
};
export type Point = { x: number; y: number };
export type Rectangle = { start: Point; end: Point };
export type Preview = { added: MidiNote[]; removed: Set<string>; box?: Rectangle };
export function layout(
  view: RollView,
  size: { width: number; height: number },
  drums: boolean,
  velocities: boolean,
  bpm: Pulse,
  beats: number,
  snap: number,
): RollLayout {
  const { width, height } = size;
  const keys = drums ? Math.min(105, Math.floor(width * 0.28)) : Math.min(60, Math.floor(width * 0.18));
  const ruler = height > 86 ? 21 : 15;
  const bottom = height - (velocities ? Math.min(53, Math.floor(height * 0.34)) : 0);
  const row = clamp(view.row, 10, 44);
  const scale = clamp(view.scale, 0.01, 2400);
  const visibleTime = (width - keys) / scale;
  const left = clamp(view.left, 0, Math.max(0, maxTime - visibleTime));
  const rows = (bottom - ruler) / row;
  const top = Math.min(127, Math.max(rows - 1, view.center + (rows - 1) / 2));
  return {
    width,
    height,
    keys,
    ruler,
    bottom,
    drums,
    beat: 60 / bpmAt(bpm, left),
    clock: bpm,
    beats,
    snap,
    row,
    scale,
    left,
    right: left + visibleTime,
    top,
    center: top - (rows - 1) / 2,
  };
}
export const lineX = (l: RollLayout, time: number) => l.keys + (time - l.left) * l.scale;
export const lineY = (l: RollLayout, pitch: number) => l.ruler + (l.top - pitch) * l.row;
export const timeAt = (l: RollLayout, x: number) => clamp((x - l.keys) / l.scale + l.left, 0, maxTime);
export const pitchAt = (l: RollLayout, y: number) => clamp(Math.ceil(l.top - (y - l.ruler) / l.row), 0, 127);
export const noteWidth = (l: RollLayout, n: MidiNote) => Math.max(4, n.duration * l.scale);
export const inView = (l: RollLayout, n: MidiNote) =>
  n.start <= l.right && n.start + n.duration >= l.left - 4 / l.scale;

export function noteIndex(notes: MidiNote[]) {
  // Imported sessions may be unsorted. Sort only once per edit. Store a
  // running end so long sustains are visible even after scrolling right.
  if (notes.some((n, i) => i > 0 && n.start < notes[i - 1].start)) notes = [...notes].sort((a, b) => a.start - b.start);
  const ends = new Float64Array(notes.length);
  for (let i = 0; i < notes.length; i++) ends[i] = Math.max(ends[i - 1] ?? 0, notes[i].start + notes[i].duration);
  return (l: RollLayout) => {
    let lo = 0,
      hi = ends.length;
    while (lo < hi) {
      const i = (lo + hi) >>> 1;
      if (ends[i] < l.left - 4 / l.scale) lo = i + 1;
      else hi = i;
    }
    const list: MidiNote[] = [];
    for (let i = lo; i < notes.length && notes[i].start <= l.right; i++) if (inView(l, notes[i])) list.push(notes[i]);
    return list;
  };
}

export function noteAt(l: RollLayout, notes: MidiNote[], p: Point) {
  const pitch = pitchAt(l, p.y);
  let best: MidiNote;
  let d = Infinity;
  for (let i = notes.length - 1; i >= 0; i--) {
    const n = notes[i],
      x = lineX(l, n.start);
    if (p.y >= l.bottom) {
      const dist = Math.abs(x + 2 - p.x);
      if (dist <= Math.min(11, Math.max(6, noteWidth(l, n) / 2)) && dist < d) {
        d = dist;
        best = n;
      }
    } else if (n.pitch === pitch && p.x >= x && p.x < x + noteWidth(l, n)) return n;
  }
  return best;
}

export function inRectangle(l: RollLayout, notes: MidiNote[], box: Rectangle) {
  const { start: s, end: e } = box;
  const left = Math.min(s.x, e.x),
    right = Math.max(s.x, e.x);
  const low = pitchAt(l, Math.max(s.y, e.y)),
    high = pitchAt(l, Math.min(s.y, e.y));
  return notes.filter(
    (n) =>
      n.pitch >= low && n.pitch <= high && lineX(l, n.start) <= right && lineX(l, n.start) + noteWidth(l, n) >= left,
  );
}
function vertical(ctx: CanvasRenderingContext2D, x: number, y: number, h: number, color: string) {
  ctx.fillStyle = color;
  ctx.fillRect(Math.round(x), y, 1, h);
}
function timing(ctx: CanvasRenderingContext2D, l: RollLayout) {
  const { beat, beats, scale, left, right, ruler, height, snap } = l;
  ctx.font = '580 10px system-ui,sans-serif';
  const bar = beats * beat,
    barWidth = bar * scale,
    beatWidth = beat * scale;
  // Skip subdivisions as the user zooms out. One grid pass scales with
  // viewport width even for day-long sessions at maximum overview.
  const from = beatAt(l.clock, left),
    to = beatAt(l.clock, right);
  if (snap && snap < 1 && snap * beatWidth >= 6) {
    for (let i = Math.ceil(from / snap); i <= Math.ceil(to / snap); i++) {
      vertical(ctx, lineX(l, secondsAt(l.clock, i * snap)), ruler, height - ruler, '#e9e7e1');
    }
  }
  const stride = beatWidth >= 11 ? 1 : beats * 2 ** Math.max(0, Math.ceil(Math.log2(45 / barWidth)));
  for (let i = Math.ceil(from / stride) * stride; i <= Math.ceil(to); i += stride) {
    const x = lineX(l, secondsAt(l.clock, i));
    const first = !(i % beats);
    const y = first ? 0 : ruler - 4;
    vertical(ctx, x, y, height - y, first ? '#aca9a2' : '#d3d0ca');
    if ((first && (barWidth >= 29 || stride >= beats)) || beatWidth >= 49) {
      ctx.fillStyle = first ? '#282625' : '#7c7872';
      ctx.fillText(String(Math.floor(i / beats) + 1) + (first ? '' : '.' + ((i % beats) + 1)), x + 4, ruler * 0.49);
    }
  }
}
export function context(canvas: HTMLCanvasElement, l: RollLayout) {
  const ctx = canvas.getContext('2d');
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  if (canvas.width !== Math.round(l.width * dpr)) canvas.width = Math.round(l.width * dpr);
  if (canvas.height !== Math.round(l.height * dpr)) canvas.height = Math.round(l.height * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.textBaseline = 'middle';
  ctx.clearRect(0, 0, l.width, l.height);
  return ctx;
}
export function paintNote(
  ctx: CanvasRenderingContext2D,
  l: RollLayout,
  n: MidiNote,
  color: string,
  selected: boolean,
  showName: boolean,
) {
  const y = lineY(l, n.pitch);
  const x = lineX(l, n.start);
  const w = noteWidth(l, n);
  ctx.fillStyle = color;
  if (y + l.row > l.ruler && y < l.bottom) {
    ctx.globalAlpha = selected ? 1 : 0.34 + (0.57 * n.velocity) / 127;
    const top = Math.max(l.ruler, y + 1);
    const height = Math.min(l.bottom, y + l.row - 1) - top;
    if (height > 0) {
      ctx.fillRect(x, top, w - 1, height);
      ctx.globalAlpha = 1;
      if (selected) {
        ctx.strokeStyle = '#0e2025';
        ctx.lineWidth = 1;
        ctx.strokeRect(x + 0.5, top + 0.5, w - 2, height - 1);
      }
      if (w >= 12) {
        ctx.fillStyle = '#ffffffad';
        ctx.fillRect(x + w - 5, top + 2, 1, Math.max(0, height - 4));
      }
      if (n.expression?.length && w >= 26 && height > 5) {
        const middle = top + height / 2;
        const right = x + w - 4;
        let from = x + 1,
          level = middle;
        ctx.lineWidth = 1.4;
        ctx.strokeStyle = '#fffef4';
        ctx.beginPath();
        ctx.moveTo(from, level);
        for (const point of n.expression) {
          from = x + 1 + (w - 5) * point.at;
          ctx.lineTo(from, level);
          level = middle - (point.bend * (height - 4)) / 4;
          ctx.lineTo(from, level);
        }
        ctx.lineTo(right, level);
        ctx.stroke();
        ctx.fillStyle = '#ffbd5a';
        for (let i = 0; i < n.expression.length; i++) {
          const p = n.expression[i];
          if (!p.modulation) continue;
          const length = (n.expression[i + 1]?.at ?? 1) - p.at;
          ctx.fillRect(x + 1 + (w - 5) * p.at, top + height - 1, (w - 5) * length, (-p.modulation * 3) / 127);
        }
      } else if (showName && height > 11 && w >= 30) {
        ctx.font = '620 10px system-ui,sans-serif';
        ctx.fillStyle = selected || n.velocity > 74 ? 'white' : '#252424';
        ctx.fillText(noteName(n.pitch), x + 3, top + height / 2, w - 10);
      }
    }
    ctx.globalAlpha = 1;
  }
  if (l.bottom < l.height) {
    ctx.fillStyle = color;
    const h = Math.max(2, ((l.height - l.bottom - 4) * n.velocity) / 127);
    ctx.fillRect(x + 1, l.height - h, 3, h);
  }
}
export function paintBoard(
  canvas: HTMLCanvasElement,
  l: RollLayout,
  visible: MidiNote[],
  active: Set<string>,
  preview: Preview | undefined,
  held: Set<number>,
  generated?: MidiNote[],
  muted = false,
) {
  if (!l.width || !l.height) return;
  const { ruler, bottom, row, width, height, keys, drums } = l;
  const ctx = context(canvas, l);
  ctx.fillStyle = '#fbfaf7';
  ctx.fillRect(0, 0, width, height);
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, ruler, width, bottom - ruler);
  ctx.clip();
  const lowest = Math.max(0, Math.floor(l.top - (bottom - ruler) / row));
  for (let p = Math.min(127, Math.ceil(l.top)); p >= lowest; p--) {
    const y = lineY(l, p),
      black = blackKey(p) && !drums;
    const c = p % 12 === 0;
    if (black || (drums && p % 2)) {
      ctx.fillStyle = '#f2f1ed';
      ctx.fillRect(keys, y, width - keys, row);
    }
    ctx.fillStyle = held.has(p) ? '#0648bd' : black ? '#403e3b' : '#fffefa';
    ctx.fillRect(0, y, keys, row);
    ctx.fillStyle = c ? '#b3b0a8' : '#dad7cf';
    ctx.fillRect(0, Math.round(y + row - 1), width, 1);
    ctx.fillStyle = black || held.has(p) ? 'white' : c ? '#0033a0' : '#54504c';
    ctx.font = (c ? '730 ' : '540 ') + (row < 13 ? 9 : 11) + 'px system-ui,sans-serif';
    ctx.fillText(drums ? percussionName(p) : noteName(p), 7, y + row / 2, keys - 12);
  }
  ctx.restore();
  ctx.fillStyle = '#e9e7e2';
  ctx.fillRect(0, 0, width, ruler);
  ctx.fillStyle = '#504d49';
  ctx.font = '640 10px system-ui,sans-serif';
  ctx.fillText('Bar', 7, ruler * 0.48);
  if (height > bottom) {
    ctx.fillStyle = '#f2f0ec';
    ctx.fillRect(0, bottom, width, height - bottom);
    ctx.fillStyle = '#c7c4bc';
    ctx.fillRect(0, bottom, width, 1);
    ctx.fillStyle = '#383532';
    ctx.fillText('Velocity', 7, bottom + (height - bottom) / 2, keys - 10);
  }
  ctx.save();
  ctx.beginPath();
  ctx.rect(keys, 0, width - keys, height);
  ctx.clip();
  timing(ctx, l);
  // Ghosts are deliberately absent from hit testing. Keep the editable
  // input on top, including when chord voicings overlap the original note.
  if (generated?.length) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(keys, ruler, width - keys, bottom - ruler);
    ctx.clip();
    ctx.fillStyle = '#7c43ab54';
    ctx.strokeStyle = '#69339c';
    ctx.lineWidth = 1;
    for (const n of generated) {
      const top = lineY(l, n.pitch);
      if (top >= bottom || top + row <= ruler) continue;
      const x = lineX(l, n.start),
        y = top + 2,
        w = noteWidth(l, n) - 1,
        h = Math.max(2, row - 4);
      ctx.fillRect(x, y, w, h);
      ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
    }
    ctx.restore();
  }
  const showNames = visible.length < 3500;
  for (const n of visible)
    if (!preview?.removed.has(n.id)) {
      const selected = active.has(n.id);
      paintNote(ctx, l, n, selected ? '#0036b2' : muted ? '#7d7770' : '#007768', selected, showNames);
    }
  if (preview) {
    for (const n of preview.added) if (inView(l, n)) paintNote(ctx, l, n, '#0036b2', true, showNames);
    if (preview.box) {
      const { start, end } = preview.box;
      ctx.strokeStyle = '#0036b2';
      ctx.fillStyle = '#0036b222';
      ctx.fillRect(start.x, start.y, end.x - start.x, end.y - start.y);
      ctx.strokeRect(start.x, start.y, end.x - start.x, end.y - start.y);
    }
  }
  ctx.restore();
  vertical(ctx, keys - 1, 0, height, '#a9a79e');
}
