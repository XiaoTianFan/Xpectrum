import type { SelectionArea } from '../../store';
import { BINS, HOP_SIZE } from './kernel';
import { fillMask, maskBounds } from './mask';

// Taper inside the union of the selected shapes. A narrow stroke still
// reaches the requested gain in its centre. Do not fade a file boundary.
function taper(weights: Uint8Array, offset: number, stride: number, size: number, radius: number) {
  for (let i = 0; i < size;) {
    if (!weights[offset + i * stride]) { i++; continue; }
    const start = i;
    while (i < size && weights[offset + i * stride]) i++;
    const length = i - start;
    const edges = Number(start > 0) + Number(i < size);
    if (!edges) continue;
    // A fractional radius avoids sudden jumps in a short edge fade.
    const width = Math.min(radius, Math.floor((length - 1) / edges));
    for (let j = 0; j < width; j++) {
      const x = (j + .5) / (width + .5);
      const factor = x * x * (3 - 2 * x);
      const left = offset + (start + j) * stride;
      const right = offset + (i - 1 - j) * stride;
      // Keep the support of the mask for the orthogonal pass.
      if (start > 0) weights[left] = Math.max(1, Math.round(weights[left] * factor));
      if (i < size) weights[right] = Math.max(1, Math.round(weights[right] * factor));
    }
  }
}

export function gainMask(selections: SelectionArea[], start: number, count: number, frames: number,
  rows: Uint16Array, weights: Uint8Array, rate: number, hardness = 100) {
  const amount = Math.max(0, Math.min(1, 1 - hardness / 100));
  if (!amount) return fillMask(selections, start, count, frames, rows, weights);
  const frequencyOnly = selections.every(s => s.type === 'frequency');
  const time = frequencyOnly ? 0 : .18 * rate / HOP_SIZE * amount;
  const bins = 24 * amount;
  // Look past both edges of each worker's tile. Two radii are needed to
  // distinguish a narrow stroke from a long run near a tile boundary.
  const margin = 2 * Math.ceil(time) + 2;
  const left = time ? Math.min(margin, start) : 0;
  const width = time ? Math.min(frames - start, count + margin) + left : count;
  const mask = time ? new Uint8Array(width * BINS) : weights;
  if (!fillMask(selections, start - left, width, frames, rows, mask)) return null;
  if (time) {
    for (let k = 0; k < BINS; k++) taper(mask, k, BINS, width, time);
    weights.set(mask.subarray(left * BINS, (left + count) * BINS));
  }
  for (let f = 0; f < count; f++) taper(weights, f * BINS, 1, BINS, bins);
  return maskBounds(start, count, weights);
}
