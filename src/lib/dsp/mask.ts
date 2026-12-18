import type { SelectionArea } from '../../store';
import { binIndexToNormalized, normalizedToBinIndex } from '../spectrogramView';
import { BINS, OVERLAP } from './kernel';

// Job ranges are half-open, unlike inclusive edit metadata.
export interface FrameSpan {
  start: number;
  end: number;
}

export function editSpans(selections: SelectionArea[], frames: number): FrameSpan[] {
  const spans = selections.map(selection => {
    let left = Math.min(selection.startX, selection.endX);
    let right = Math.max(selection.startX, selection.endX);
    if (selection.type === 'frequency') {
      left = 0;
      right = 1;
    } else if (selection.points?.length) {
      for (const p of selection.points) {
        left = Math.min(left, p.x);
        right = Math.max(right, p.x);
      }
    }
    const radius = selection.type === 'brush' ? brushWidth(selection, frames) / 2 : 0;
    // A changed window affects three adjacent windows on each side. Include
    // one extra column for Canvas anti-aliasing at path boundaries.
    const pad = OVERLAP + 1;
    return {
      start: Math.max(0, Math.floor(left * frames - radius) - pad),
      end: Math.min(frames, Math.ceil(right * frames + radius) + pad),
    };
  }).sort((a, b) => a.start - b.start);

  const merged: FrameSpan[] = [];
  for (const span of spans) {
    const previous = merged[merged.length - 1];
    if (previous && span.start <= previous.end) previous.end = Math.max(previous.end, span.end);
    else merged.push(span);
  }
  return merged;
}

function brushWidth(selection: SelectionArea, frames: number) {
  if (selection.brushSizeXNorm) return selection.brushSizeXNorm * frames;
  if (selection.brushSizeNorm) return selection.brushSizeNorm * Math.min(frames, BINS);
  return selection.brushSize || 10;
}

let lastMap: ReturnType<typeof makeMap> | undefined;

function makeMap(sampleRate: number, height: number) {
  return {
    sampleRate, height,
    bins: Uint16Array.from({ length: height }, (_, row) =>
      normalizedToBinIndex(row / (height - 1), BINS, sampleRate)),
    rows: Uint16Array.from({ length: BINS }, (_, bin) =>
      Math.round(binIndexToNormalized(bin, BINS, sampleRate) * (BINS - 1))),
  };
}

export function melMap(sampleRate: number, height: number) {
  if (lastMap?.sampleRate !== sampleRate || lastMap.height !== height) lastMap = makeMap(sampleRate, height);
  return lastMap;
}

// A single box is separable. Build one column and reuse it for every fully
// covered frame; fractional boundary pixels retain their area coverage.
function rectangleMask(selection: SelectionArea, start: number, count: number, frames: number, rows: Uint16Array, weights: Uint8Array) {
  const x0 = selection.type === 'frequency' ? 0 : Math.min(selection.startX, selection.endX) * frames;
  const x1 = selection.type === 'frequency' ? frames : Math.max(selection.startX, selection.endX) * frames;
  const y0 = selection.type === 'time' ? 0 : Math.min(selection.startY, selection.endY) * BINS;
  const y1 = selection.type === 'time' ? BINS : Math.max(selection.startY, selection.endY) * BINS;
  const column = new Uint8Array(BINS);
  for (let k = 0; k < BINS; k++) {
    const y = rows[k];
    column[k] = Math.round(Math.max(0, Math.min(y1, y + 1) - Math.max(y0, y)) * 255);
  }
  for (let f = 0; f < count; f++) {
    const x = start + f;
    const width = Math.min(x1, x + 1) - Math.max(x0, x);
    if (width >= 1) weights.set(column, f * BINS);
    else if (width > 0) {
      for (let k = 0; k < BINS; k++) weights[f * BINS + k] = Math.round(width * column[k]);
    }
  }
}

// Reuse one bounded scratch canvas per worker. On mobile a long freehand
// export can otherwise exceed the canvas budget before garbage collection.
let scratch: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;

function rasterize(selections: SelectionArea[], start: number, count: number, frames: number, x: number, length: number) {
  // Always rasterize in document coordinates, clipped to a small time slice.
  // A worker without OffscreenCanvas retries this job on the page. Use
  // the native DOM canvas there even if OffscreenCanvas has partial support.
  if (!scratch) {
    if (typeof document === 'undefined') {
      scratch = new OffscreenCanvas(count, BINS).getContext('2d', { willReadFrequently: true });
    } else {
      const canvas = document.createElement('canvas');
      canvas.width = count;
      canvas.height = BINS;
      scratch = canvas.getContext('2d', { willReadFrequently: true });
    }
  }
  const ctx = scratch;
  if (!ctx) throw new Error('A 2D canvas is required to draw a selection mask.');
  if (ctx.canvas.width !== count) ctx.canvas.width = count;
  ctx.resetTransform();
  ctx.fillStyle = 'black';
  ctx.fillRect(0, 0, count, BINS);
  ctx.translate(-start, 0);
  ctx.fillStyle = 'white';
  ctx.strokeStyle = 'white';
  for (const sel of selections) {
    if (sel.type === 'lasso' || sel.type === 'brush') {
      const points = sel.points;
      if (!points?.length) continue;
      const width = brushWidth(sel, frames);
      const scale = sel.type === 'brush' && sel.brushSizeYNorm ? sel.brushSizeYNorm * BINS / width : 1;
      ctx.save();
      ctx.scale(1, scale);
      ctx.beginPath();
      ctx.moveTo(points[0].x * frames, points[0].y * BINS / scale);
      for (let j = 1; j < points.length; j++) ctx.lineTo(points[j].x * frames, points[j].y * BINS / scale);
      if (sel.type === 'brush') {
        ctx.lineWidth = width;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.stroke();
      } else ctx.fill();
      ctx.restore();
    } else {
      const fullX = sel.type === 'frequency';
      const fullY = sel.type === 'time';
      ctx.fillRect(
        fullX ? 0 : Math.min(sel.startX, sel.endX) * frames,
        fullY ? 0 : Math.min(sel.startY, sel.endY) * BINS,
        fullX ? frames : Math.abs(sel.endX - sel.startX) * frames,
        fullY ? BINS : Math.abs(sel.endY - sel.startY) * BINS,
      );
    }
  }
  return ctx.getImageData(x - start, 0, length, BINS).data;
}

export function fillMask(selections: SelectionArea[], start: number, count: number, frames: number, rows: Uint16Array, weights: Uint8Array) {
  weights.fill(0, 0, count * BINS);
  if (selections.length === 1 && selections[0].type !== 'brush' && selections[0].type !== 'lasso') {
    rectangleMask(selections[0], start, count, frames, rows, weights);
  } else {
    // Canvas anti-aliasing depends on the clip rectangle. Use identical,
    // document-aligned strips in overlapping jobs, including their halos.
    const strip = 1024;
    for (let x = start; x < start + count;) {
      const origin = Math.floor(x / strip) * strip;
      const width = Math.min(frames - origin, strip);
      const end = Math.min(start + count, origin + width);
      const first = x, length = end - x;
      const pixels = rasterize(selections, origin, width, frames, x, length);
      for (; x < end; x++) {
        for (let k = 0; k < BINS; k++) {
          weights[(x - start) * BINS + k] = pixels[(rows[k] * length + x - first) * 4];
        }
      }
    }
  }

  return maskBounds(start, count, weights);
}

export function maskBounds(start: number, count: number, weights: Uint8Array) {
  let minX = count, maxX = -1, minBin = BINS, maxBin = -1;
  for (let f = 0; f < count; f++) {
    let lo = 0, hi = BINS - 1;
    while (lo < BINS && !weights[f * BINS + lo]) lo++;
    if (lo === BINS) continue;
    while (hi > lo && !weights[f * BINS + hi]) hi--;
    minX = Math.min(minX, f);
    maxX = f;
    minBin = Math.min(minBin, lo);
    maxBin = Math.max(maxBin, hi);
  }
  if (maxX < 0) return null;
  return {
    dirtyFrameRange: { start: start + minX, end: start + maxX },
    dirtyBinRange: { start: minBin, end: maxBin },
  };
}

// Extend the nearest mask column into analysis windows centered beyond
// the file. The PCM itself is zero-padded, never repeated.
export function extendMask(weights: Uint8Array, left: number, end: number, count: number) {
  for (let i = 0; i < left; i++) weights.copyWithin(i * BINS, left * BINS, (left + 1) * BINS);
  for (let i = end; i < count; i++) weights.copyWithin(i * BINS, (end - 1) * BINS, end * BINS);
}
