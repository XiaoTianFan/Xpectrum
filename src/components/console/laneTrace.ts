import { type AutomationParameter, fraction } from '../../lib/console/automation';
import { type Point, clamp } from '../../lib/console/model';
import { firstPoint } from '../../lib/console/pointOps';

export type Trace = {
  plot: Point[];
  parameter: AutomationParameter;
  scale: number;
  offset: number;
  width: number;
  height: number;
  color: string;
  dpr: number;
};

// The visible plot contains a few points per physical column even for a
// 50k-point lane. Keep the common outline on the canvas when only a short
// segment changes. Include both adjacent segments and their joins. Any
// change to the viewport, value transform or device scale repaints it all.
export function paintTrace(g: CanvasRenderingContext2D, next: Trace, prior?: Trace) {
  const { plot, parameter: p, scale, offset, width, height, color, dpr } = next;
  const x = (i: number) => plot[i].time * scale - offset;
  const w = g.canvas.width,
    h = g.canvas.height;
  let left = 0,
    right = w;
  if (
    prior &&
    prior.parameter === p &&
    prior.color === color &&
    prior.scale === scale &&
    prior.offset === offset &&
    prior.width === width &&
    prior.height === height &&
    prior.dpr === dpr
  ) {
    const old = prior.plot;
    const length = Math.min(plot.length, old.length);
    let a = 0,
      b = 0;
    while (a < length && plot[a] === old[a]) a++;
    if (a === old.length && a === plot.length) return;
    while (b < length - a && plot[plot.length - 1 - b] === old[old.length - 1 - b]) b++;
    // Snap the clear and clip to identical integer device pixels. Repeated
    // antialiased clears on a fractional boundary can leave hairlines.
    if (a) left = clamp(Math.floor(((x(a - 1) - 4) * w) / width), 0, w);
    if (b) right = clamp(Math.ceil(((x(plot.length - b) + 4) * w) / width), 0, w);
    if (left >= right) return;
  }
  const y = (i: number) => 2 + (height - 4) * (1 - fraction(p, plot[i].value));
  const stepped = !!(p.toggle || p.discrete || p.choices);
  // Use identical path boundaries for a fresh trace and a partial edit.
  // Rasterizers can otherwise shade a short stroke differently from one
  // enormous path even at identical coordinates.
  const tile = 64;
  const stop = right;
  for (left -= left % tile; left < stop; left += tile) {
    right = Math.min(w, left + tile);
    const begin = Math.max(0, firstPoint(plot, ((left * width) / w + offset - 3) / scale) - 1);
    const end = Math.min(plot.length, firstPoint(plot, ((right * width) / w + offset + 3) / scale) + 1);
    g.save();
    g.setTransform(1, 0, 0, 1, 0, 0);
    if (left || right < w) {
      g.beginPath();
      g.rect(left, 0, right - left, h);
      g.clip();
    }
    g.clearRect(left, 0, right - left, h);
    g.setTransform(w / width, 0, 0, h / height, 0, 0);
    let last = y(begin);
    g.beginPath();
    g.moveTo(begin ? x(begin) : -16, last);
    for (let i = begin; i < end; i++) {
      const px = x(i);
      if (stepped) g.lineTo(px, last);
      last = y(i);
      g.lineTo(px, last);
    }
    if (end === plot.length) g.lineTo(width + 16, last);
    g.strokeStyle = color;
    g.lineWidth = 2.3;
    g.lineJoin = 'round';
    g.stroke();
    g.restore();
  }
}
