import type { PcmAudio } from '../dsp/pcm';
import { mapTime, type Point } from './warp';

// Source-time attacks survive pin and speed changes. Only store event
// indices. They are mapped to the new output clock on each request.
const sources = new WeakMap<PcmAudio, Map<number, number[]>>();
type Attack = { sample: number; time: number };
// Read only pages near the current playback position. A 1 ms energy
// envelope and its high-frequency counterpart find new attacks. Include
// enough overlap for identical decisions on either side of a page seam.
export function attacks(src: PcmAudio) {
  const rate = src.sampleRate,
    unit = Math.max(4, Math.round(rate / 1000)),
    cells = 256,
    block = unit * cells;
  const cache = sources.get(src) ?? new Map<number, number[]>();
  if (!src.streaming) sources.set(src, cache);
  const left = 28,
    right = 16,
    n = cells + left + right;
  const energy = new Float64Array(n),
    flux = new Float64Array(n),
    peak = new Float64Array(n),
    where = new Int32Array(n),
    scores = new Float64Array(n),
    x = new Float32Array(n * unit);
  function read(page: number) {
    const known = cache.get(page);
    if (known) return known;
    const base = page * block;
    energy.fill(0);
    flux.fill(0);
    peak.fill(0);
    where.fill(0);
    const origin = base - left * unit;
    const start = Math.max(0, origin),
      stop = Math.min(src.length, origin + unit * n);
    for (let c = 0; c < src.numberOfChannels; c++) {
      src.copyTo(x, 0, c, start, stop - start);
      let prev = 0;
      for (let j = 0; j < stop - start; ) {
        const k = Math.floor((j + start - origin) / unit);
        const last = Math.min(stop - start, origin + (k + 1) * unit - start);
        let e = 0,
          d = 0;
        let best = peak[k];
        for (; j < last; j++) {
          const v = x[j],
            delta = (v - prev) ** 2;
          e += v * v;
          d += delta;
          if (delta > best) {
            best = delta;
            where[k] = j + start;
          }
          prev = v;
        }
        peak[k] = best;
        energy[k] += e;
        flux[k] += d;
      }
    }

    for (let k = 16; k < n - 1; k++) {
      let a = 1e-10 * unit,
        b = 1e-12 * unit;
      for (let j = k - 12; j < k; j++) {
        a = Math.max(a, energy[j]);
        b = Math.max(b, flux[j]);
      }
      scores[k] = Math.max(energy[k] / a / 3.6, flux[k] / b / 5.5);
    }
    const events: number[] = [];
    for (let k = left; k < n - right; k++) {
      if (scores[k] <= 1) continue;
      let keep = true;
      for (let j = k - 9; j <= k + 9; j++) {
        if (scores[j] > scores[k] || (scores[j] === scores[k] && j < k)) {
          keep = false;
          break;
        }
      }
      if (!keep) continue;
      // Move the coarse detection onto the strongest local edge, even
      // when a drum onset straddles two cells or occurs on only one side.
      let best = k;
      for (let j = k + 1; j < k + 4; j++) if (peak[j] > peak[best] * 1.1) best = j;
      if (where[best] > 0 && where[best] < src.length) events.push(where[best]);
    }
    if (cache.size >= 64) cache.delete(cache.keys().next().value);
    cache.set(page, events);
    return events;
  }
  return (map: Point[], lo: number, hi: number) => {
    const events: Attack[] = [];
    const length = Math.round(map.at(-1).y * rate);
    const a = Math.max(0, Math.floor((lo - unit * 4) / block)),
      b = Math.floor(Math.min(src.length - 1, hi + unit * 4) / block);
    if (lo <= 0) events.push({ sample: 0, time: 0 });
    for (let p = a; p <= b; p++) {
      for (const sample of read(p)) {
        if (sample < lo || sample > hi) continue;
        const time = Math.round(mapTime(map, sample / rate) * rate);
        if (time > 0 && time < length && time !== events.at(-1)?.time) events.push({ sample, time });
      }
    }
    if (hi >= src.length) events.push({ sample: src.length, time: length });
    return events;
  };
}
