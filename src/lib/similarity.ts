import type { SelectionArea } from '../store';
import { BINS, HOP_SIZE, WINDOW_SIZE } from './dsp/kernel';

export type Similarity = { threshold: number; allBands: boolean };
export type Match = { score: number; dx: number; dy: number };
export const defaultSimilarity: Similarity = { threshold: 85, allBands: true };
export const matchLimit = 100;

// Decode the renderer's packed powers once. Compress dynamic range to
// compare timbre and envelope across different performance levels.
// The worker consumes the existing spectrogram in bounded batches. An
// integral image then gives constant-time mean energy for any patch cell.
export function buildGrid(frames: number, channels: number, samples?: number) {
  const bits = new Uint32Array(1),
    float = new Float32Array(bits.buffer);
  const strength = Float32Array.from({ length: 65536 }, (_, i) => {
    bits[0] = i << 15;
    return Math.pow(float[0], 0.28);
  });

  const height = 160,
    width = Math.min(frames, 18000),
    stride = height + 1;
  const sum = new Float64Array((width + 1) * stride);
  const pane = BINS / channels;
  let frame = 0;
  const bands = Uint16Array.from({ length: BINS }, (_, k) => Math.floor(((k % pane) * height) / pane));
  function append(levels: Uint16Array) {
    for (let i = 0; i < levels.length; i += BINS, frame++) {
      const start = (1 + Math.floor((frame * width) / frames)) * stride + 1;
      for (let j = 0; j < BINS; j++) {
        const idx = start + bands[j];
        sum[idx] = Math.max(sum[idx], strength[levels[i + j]]);
      }
    }
  }
  function finish() {
    for (let x = 1; x <= width; x++) {
      let v = 0;
      for (let i = x * stride + 1; i < (x + 1) * stride; i++) {
        v += sum[i];
        sum[i] = v + sum[i - stride];
      }
    }
    // An STFT frame represents the centre of a window. Translate returned
    // matches by hops, so an offset near EOF does not gain an extra window.
    const scale = samples ? ((samples / HOP_SIZE) * width) / frames : width;
    const offset = samples ? ((WINDOW_SIZE / (2 * HOP_SIZE)) * width) / frames : 0;
    return { width, height, sum, scale, offset };
  }
  return { append, finish };
}
type Grid = ReturnType<ReturnType<typeof buildGrid>['finish']>;

function bounds(s: SelectionArea) {
  let x0 = Math.min(s.startX, s.endX),
    x1 = Math.max(s.startX, s.endX),
    y0 = Math.min(s.startY, s.endY),
    y1 = Math.max(s.startY, s.endY);
  for (const p of s.points ?? []) {
    x0 = Math.min(x0, p.x);
    x1 = Math.max(x1, p.x);
    y0 = Math.min(y0, p.y);
    y1 = Math.max(y1, p.y);
  }
  const rx = (s.brushSizeXNorm ?? 0) / 2,
    ry = (s.brushSizeYNorm ?? 0) / 2;
  return {
    x0: s.type === 'frequency' ? 0 : Math.max(0, x0 - rx),
    x1: s.type === 'frequency' ? 1 : Math.min(1, x1 + rx),
    y0: s.type === 'time' ? 0 : Math.max(0, y0 - ry),
    y1: s.type === 'time' ? 1 : Math.min(1, y1 + ry),
  };
}

// Sample only cells under the outline. An anisotropic brush has different
// time and frequency radii when the user draws in a zoomed view.
function inside(s: SelectionArea, x: number, y: number, rx: number, ry: number) {
  if (!s.points?.length) return true;
  let contained = false;
  const a = Math.max(rx, (s.brushSizeXNorm ?? 0) / 2),
    b = Math.max(ry, (s.brushSizeYNorm ?? 0) / 2);
  for (let i = 0; i < s.points.length; i++) {
    const p = s.points[i],
      q = s.points[i - 1] ?? s.points.at(-1);
    if (s.type === 'brush') {
      if (!i) continue;
      const dx = (q.x - p.x) / a,
        dy = (q.y - p.y) / b,
        u = (x - p.x) / a,
        v = (y - p.y) / b;
      const t = Math.max(0, Math.min(1, (dx * u + dy * v) / (dx * dx + dy * dy || 1)));
      if ((u - t * dx) ** 2 + (v - t * dy) ** 2 <= 1) return true;
    } else if (p.y > y !== q.y > y && x < p.x + ((q.x - p.x) * (y - p.y)) / (q.y - p.y)) contained = !contained;
  }
  return contained;
}

export function findSimilar(grid: Grid, selections: SelectionArea[], allBands: boolean) {
  const seed = selections.at(-1);
  if (!seed) return [];
  const { width, height, sum, scale: timeScale, offset: timeOffset } = grid,
    stride = height + 1;
  const boxes = selections.map(bounds),
    box = boxes.at(-1);
  const { x0, x1, y0, y1 } = box;
  const column = (x: number) => Math.max(0, Math.min(width, x * timeScale - timeOffset));
  const left = Math.min(width - 1, Math.round(column(x0))),
    top = Math.min(height - 1, Math.round(y0 * height));
  const w = Math.max(1, Math.round(column(x1)) - left),
    h = Math.max(1, Math.round(y1 * height) - top);
  const across = seed.type === 'frequency' || (allBands && seed.type !== 'time');
  const nx = Math.min(22, w),
    ny = Math.min(22, h);
  const cells: { a: number; b: number; c: number; d: number; scale: number; ref: number }[] = [];
  const origin = left * stride + top;
  let energy = 0;
  for (let i = 0; i < nx; i++)
    for (let j = 0; j < ny; j++) {
      if (
        !inside(
          seed,
          x0 + ((i + 0.5) * (x1 - x0)) / nx,
          y0 + ((j + 0.5) * (y1 - y0)) / ny,
          ((x1 - x0) / nx) * 0.65,
          ((y1 - y0) / ny) * 0.65,
        )
      )
        continue;
      const a = Math.floor((w * i) / nx) * stride + Math.floor((h * j) / ny);
      const b = Math.floor((w * (i + 1)) / nx) * stride + Math.floor((h * j) / ny);
      const c = Math.floor((w * i) / nx) * stride + Math.floor((h * (j + 1)) / ny),
        d = b + c - a;
      const scale = stride / ((b - a) * (c - a));
      const ref = (sum[origin + d] - sum[origin + b] - sum[origin + c] + sum[origin + a]) * scale;
      energy += ref * ref;
      cells.push({ a, b, c, d, ref, scale });
    }
  if (!(energy > 1e-10)) return [];
  function score(x: number, y: number) {
    const offset = x * stride + y;
    let xy = 0,
      yy = 0;
    for (let k = 0; k < cells.length; k++) {
      const { a, b, c, d, ref, scale } = cells[k];
      const v = (sum[offset + d] - sum[offset + b] - sum[offset + c] + sum[offset + a]) * scale;
      xy += ref * v;
      yy += v * v;
    }
    if (yy < energy * 0.005) return 0;
    // Squared cosine similarity with a small level penalty. This keeps
    // quiet repeats but rejects silent patches and low-level leakage.
    const agreement = (xy * xy) / (energy * yy);
    return Math.min(100, 100 * agreement * Math.exp(-0.085 * Math.abs(Math.log(yy / energy))));
  }
  const existing = boxes.map((b) => ({ x: column(b.x0), y: b.y0 * height, r: column(b.x1), t: b.y1 * height }));
  const intersects = (x: number, y: number) =>
    (x === left && y === top) ||
    existing.some(
      (b) => Math.min(b.r, x + w) - Math.max(x, b.x) > 0.5 && Math.min(b.t, y + h) - Math.max(y, b.y) > 0.5,
    );
  const minX = 0,
    maxX = width - w,
    minY = across ? 0 : top,
    maxY = across ? height - h : top;
  let sx = Math.max(1, Math.floor(w / 22)),
    sy = Math.max(1, Math.floor(h / 20));
  while ((maxX / sx + 1) * ((maxY - minY) / sy + 1) * cells.length > 38000000) {
    if (w / sx >= h / sy || !across) sx++;
    else sy++;
  }
  const candidates: { x: number; y: number; score: number }[] = [];
  // Bound scratch space even when every single frame could be a candidate.
  let floor = 0;
  const trim = () => {
    candidates.sort((a, b) => b.score - a.score);
    if (candidates.length > 4096) {
      candidates.length = 4096;
      floor = candidates.at(-1).score;
    }
  };
  // Keep local maxima along time so sustained passages can't crowd out
  // shorter occurrences. Refine the best candidates at single-cell precision.
  for (let y = minY; y <= maxY; y += sy) {
    let last = 0,
      prior = 0;
    for (let x = minX; x <= maxX + sx; x += sx) {
      const value = x > maxX || intersects(x, y) ? 0 : score(x, y);
      if (last > floor && last >= prior && last >= value) {
        candidates.push({ x: x - sx, y, score: last });
        if (candidates.length >= 16384) trim();
      }
      prior = last;
      last = value;
    }
  }
  trim();
  const hits: Match[] = [];
  for (const match of candidates) {
    let { x, y, score: value } = match;
    if (intersects(x, y)) continue;
    for (let step = Math.ceil(Math.max(sx, across ? sy : 1) / 2); step >= 1; step = Math.floor(step / 2)) {
      const cx = x,
        cy = y;
      for (const i of [cx - step, cx, cx + step])
        for (const j of across ? [cy - step, cy, cy + step] : [cy]) {
          if ((i === cx && j === cy) || i < minX || i > maxX || j < minY || j > maxY || intersects(i, j)) continue;
          const v = score(i, j);
          if (v > value) {
            x = i;
            y = j;
            value = v;
          }
        }
    }
    existing.push({ x, y, r: x + w, t: y + h });
    // Local quadratic interpolation removes most sub-hop timing error.
    let sub = 0;
    if (x > 0 && x < maxX) {
      const l = score(x - 1, y),
        r = score(x + 1, y),
        curvature = 2 * value - l - r;
      if (curvature > 1e-6 && l <= value && r <= value) sub = (r - l) / 2 / curvature;
    }
    hits.push({
      dx: Math.max(-x0, Math.min(1 - x1, (x + sub - left) / timeScale)),
      dy: Math.max(-y0, Math.min(1 - y1, (y - top) / height)),
      score: Math.round(value * 100) / 100,
    });
    if (hits.length >= matchLimit) break;
  }
  return hits.sort((a, b) => b.score - a.score);
}

export function shiftedRegion(seed: SelectionArea, { dx, dy }: Match, id: string): SelectionArea {
  return {
    ...seed,
    id,
    startX: seed.startX + dx,
    endX: seed.endX + dx,
    startY: seed.startY + dy,
    endY: seed.endY + dy,
    points: seed.points?.map((p) => ({ x: p.x + dx, y: p.y + dy })),
  };
}
