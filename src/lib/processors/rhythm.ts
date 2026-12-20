import { mapTime } from './warp';
import type { TimeBlock } from './retime';
import type { PcmAudio } from '../dsp/pcm';
import { attacks } from './attacks';
import { audioMargins } from './prediction';

type Acceleration = {
  rhythm_buffer: (size: number) => number;
  rhythm_blend: (
    tail: number,
    fresh: number,
    segment: number,
    mix: number,
    channels: number,
    row: number,
    n: number,
    hop: number,
  ) => void;
  fractional: (x: number, h: number, y: number, size: number, src: number) => void;
  similarities: (
    x: number,
    y: number,
    out: number,
    count: number,
    step: number,
    stride: number,
    channels: number,
    row: number,
    n: number,
    power: number,
    scratch: number,
  ) => void;
  memory: WebAssembly.Memory;
};

// A transient-anchored form of waveform-similarity overlap add (WSOLA).
// Keep one common lag across channels, even for anti-phase stereo. Each
// centre contributes a grain on either side. Successive calls can stop
// anywhere, including between an attack and its nearest regular centre.
export function rhythmReader(src: PcmAudio, instance?: WebAssembly.Instance) {
  const api = instance?.exports as unknown as Acceleration;
  const wasm = api?.rhythm_buffer ? api : undefined;
  const rate = src.sampleRate;
  const hop = Math.max(24, Math.round(rate * 0.012)),
    radius = Math.round(rate * 0.027);
  const find = attacks(src);
  const pad = audioMargins(src, 2 * hop, 2 * hop);
  const width = hop + radius + 48;
  const margin = 24;
  // The vectorized loops process eight outputs and eight search candidates
  // at a time. Reserve the tail lanes even on a short, final overlap.
  const row = width * 2 + 4 * hop + 8;
  const step = Math.max(1, Math.floor(rate / 12000));
  const scores = Math.ceil((2 * radius) / step) + 9;
  const doubles = margin * 2 + scores + 2 * hop;
  const scratch = doubles + Math.ceil((src.numberOfChannels * row) / 2);
  // Search and interpolation share temporary double-precision rows.
  // Reserve one more hop for the offset table after the search data.
  const words = scratch + src.numberOfChannels * row + hop;
  const base = wasm?.rhythm_buffer(words) ?? 0;
  const memory = wasm?.memory.buffer ?? new ArrayBuffer(scratch * 8);
  const taps = new Float64Array(memory, base, margin * 2);
  const results = new Float64Array(memory, base + 8 * margin * 2, scores);
  const rows = (offset: number, n: number) =>
    src.planes.map((_, c) => new Float32Array(memory, base + 8 * doubles + 4 * (row * c + offset), n));
  const work = rows(0, 2 * width);
  const tail = rows(width * 2, hop);
  const fresh = rows(width * 2 + hop, 2 * hop + 8);
  const mix = new Float64Array(memory, base + 8 * (doubles - 2 * hop), hop);
  const shorter = new Float64Array(memory, base + 8 * (doubles - hop), hop);
  function weights(x: Float64Array, n: number) {
    for (let j = 0; j < n; j++) x[j] = 0.5 - 0.5 * Math.cos((Math.PI * j) / n);
  }
  weights(mix, hop);
  let lastLength = hop;
  function load(from: number, to: number) {
    const a = Math.max(0, from),
      b = Math.min(src.length, to);
    for (let c = 0; c < work.length; c++) {
      const x = work[c];
      if (from < 0) x.set(pad(c, false).subarray(2 * hop + from), 0);
      if (to > b) x.set(pad(c, true).subarray(0, to - b), b - from);
      if (b > a) src.copyTo(x, a - from, c, a, b - a);
    }
  }
  // The lag penalty favours local matches in noisy regions but relaxes on
  // nearly periodic signals. A strong penalty can pull bass notes out of tune.
  function search(center: number, limit: number, n: number) {
    const stride = Math.max(1, Math.round(rate / 4500));
    let best = -Infinity,
      index = center;
    let power = 0;
    for (const chan of tail) for (let j = 0, alt = 0; j < n; j += stride + alt, alt ^= 1) power += chan[j] ** 2;
    if (power < 1e-18) return center + margin;
    const scoreAt = (at: number, match: number) => {
      const score = match - ((0.00002 + Math.min(0.055, 0.8 * (1 - match))) * Math.abs(at - center)) / hop;
      if (score > best) {
        best = score;
        index = at;
      }
    };
    const test = (at: number) => {
      let energy = 0,
        cross = 0;
      for (let c = 0; c < tail.length; c++) {
        const x = work[c],
          y = tail[c];
        for (let j = 0, alt = 0; j < n; j += stride + alt, alt ^= 1) {
          const v = x[margin + at + j];
          cross += v * y[j];
          energy += v * v;
        }
      }
      scoreAt(at, (2 * cross) / (power + energy));
    };
    test(center);
    if (wasm) {
      const count = Math.floor(limit / step) + 1;
      wasm.similarities(
        work[0].byteOffset + 4 * margin,
        tail[0].byteOffset,
        results.byteOffset,
        count,
        step,
        stride,
        tail.length,
        row,
        n,
        power,
        base + 8 * scratch,
      );
      for (let i = 0; i < count; i++) scoreAt(i * step, results[i]);
    } else for (let i = 0; i <= limit; i += step) test(i);
    const guess = index;
    for (let j = Math.max(0, guess - step); j <= Math.min(guess + step, limit); j++) test(j);
    return refine(index, n);
  }
  // Fit y = a x + b (x[t+1] - x[t-1])/2 over the overlap. For a sine
  // the difference is sin(omega) times its quadrature. Convert the fitted
  // phase to a fractional delay, bounded to the winning sample's cell.
  function refine(i: number, n: number) {
    let xx = 0,
      xd = 0,
      dd = 0,
      xy = 0,
      dy = 0,
      xt = 0;
    for (let c = 0; c < tail.length; c++) {
      const x = work[c],
        y = tail[c];
      for (let j = 0, alt = 0; j < n; j += 3 + alt, alt ^= 1) {
        const k = margin + i + j;
        const a = x[k],
          d = (x[k + 1] - x[k - 1]) * 0.5;
        xx += a * a;
        xd += a * d;
        dd += d * d;
        xy += y[j] * a;
        dy += y[j] * d;
        xt += a * (x[k + 1] + x[k - 1]) * 0.5;
      }
    }
    const u = xy * dd - dy * xd,
      v = dy * xx - xy * xd;
    if (!(u > 0 && xx > 1e-15) || Math.abs(v) < 1e-5 * u) return i + margin;
    const w = Math.acos(Math.max(-0.99999, Math.min(0.99999, xt / xx)));
    const frac = Math.atan2(v * Math.sin(w), u) / w;
    return i + margin + Math.min(0.5, Math.max(-0.5, frac));
  }
  // 48-tap Blackman-windowed sinc. All channels use one normalized row;
  // exact transients and integer lags skip interpolation altogether.
  function shift(lag: number, n: number) {
    if (Number.isInteger(lag)) {
      for (let c = 0; c < tail.length; c++) fresh[c].set(work[c].subarray(lag, lag + n));
      return;
    }
    const first = Math.floor(lag) - margin + 1;
    let sum = 0;
    const amp = Math.sin(Math.PI * (lag - first)) / Math.PI;
    for (let k = 0; k < taps.length; k++) {
      const x = lag - first - k;
      const w = 0.42 + 0.5 * Math.cos((Math.PI * x) / margin) + 0.08 * Math.cos((2 * Math.PI * x) / margin);
      taps[k] = ((k % 2 ? -amp : amp) * w) / x;
      sum += taps[k];
    }
    for (let j = 0; j < taps.length; j++) taps[j] /= sum;
    for (let c = 0; c < tail.length; c++) {
      const y = fresh[c],
        x = work[c];
      if (wasm) {
        wasm.fractional(x.byteOffset + first * 4, taps.byteOffset, y.byteOffset, n, base + 8 * scratch);
        continue;
      }
      for (let i = 0; i < n; i++) {
        let v = 0;
        for (let j = 0; j < taps.length; j += 4) {
          const k = i + first + j;
          v += x[k] * taps[j] + x[k + 1] * taps[j + 1] + x[k + 2] * taps[j + 2] + x[k + 3] * taps[j + 3];
        }
        y[i] = v;
      }
    }
  }

  let next = -1,
    pos = -1;
  const segment = rows(2 * width + 3 * hop + 8, hop);
  let segmentEnd = -1;
  return ({ out, offset, start, end, map }: TimeBlock) => {
    const at = (p: number) => Math.round(mapTime(map, p / rate, true) * rate);
    const events = find(map, at(Math.max(0, start - hop * 3)) - width * 2, at(end + hop * 3) + width * 2);
    let cursor = 0;
    // Limit the support between close attacks so a grain cannot contain
    // its neighbour as well. The grid stays reproducible across reads.
    const bounds = (time: number) => {
      while (cursor < events.length && events[cursor].time <= time) cursor++;
      const a = events[cursor - 1],
        b = events[cursor];
      const step = a && b ? Math.max(1, Math.min(hop, Math.floor((b.sample - a.sample) * 0.34))) : hop;
      return { a, b, step };
    };
    const nextPoint = (time: number) => {
      const { b, step } = bounds(time);
      return Math.min(b?.time ?? Infinity, (Math.floor(time / step) + 1) * step);
    };
    const choose = (time: number, n: number) => {
      const { a, b, step } = bounds(time);
      const before = a ? time - a.time : Infinity,
        after = b ? b.time - time : Infinity;
      let forced = 0;
      if (Math.min(before, after) <= step) {
        const anchor = before < after ? a : b;
        forced = anchor.sample + time - anchor.time;
      }
      const target = at(time);
      let range = Math.round(rate * 0.007);
      // The normalized second difference estimates squared angular
      // frequency at low frequencies. Search at least half a period for
      // bass, keeping the shorter neighbourhood for brighter material.
      if (n && Math.min(before, after) > step) {
        let power = 0,
          deriv = 0;
        for (const x of tail)
          for (let i = 1; i < n - 1; i += 5) {
            power += x[i] ** 2;
            deriv += x[i] * (2 * x[i] - x[i - 1] - x[i + 1]);
          }
        if (deriv > 0) range = Math.min(radius, Math.max(range, Math.round(3.75 * Math.sqrt(power / deriv))));
      }
      // Constrain the centre *before* opening the search window. Otherwise
      // an extreme slow-down can put an earlier attack into a second grain.
      const low = a ? a.sample + n + Math.round(step * 0.16) : 0;
      const high = b ? b.sample - step - 1 : src.length;
      const center = high < low ? target : Math.min(high, Math.max(low, target));
      let lo = Math.max(low, center - range),
        hi = Math.min(high, center + range);
      if (hi < lo || Math.min(before, after) <= step || !n) {
        const chosen = Math.min(before, after) <= step ? forced : center;
        hi = lo = Math.max(0, Math.min(src.length, chosen));
      }
      load(lo - n - margin, hi + hop + margin);
      const lag = hi === lo ? margin : search(center - lo, hi - lo, n);
      shift(lag, n + hop);
    };
    if (next !== start) {
      const { a, step } = bounds(start);
      pos = Math.max(a?.time ?? 0, Math.floor(start / step) * step);
      choose(pos, 0);
      for (let c = 0; c < tail.length; c++) tail[c].set(fresh[c].subarray(0, hop));
      segmentEnd = pos;
    }
    let pointer = start;
    while (pointer < end) {
      if (segmentEnd <= pointer) {
        pos = segmentEnd;
        const q = nextPoint(pos);
        const n = q - pos;
        choose(q, n);
        // Preserve power in decorrelated overlaps. Limit the correction
        // when the levels differ or a strong transient occupies one side.
        const curve = n === hop ? mix : shorter;
        if (n !== hop && lastLength !== n) {
          weights(curve, n);
          lastLength = n;
        }
        if (wasm) {
          wasm.rhythm_blend(
            tail[0].byteOffset,
            fresh[0].byteOffset,
            segment[0].byteOffset,
            curve.byteOffset,
            tail.length,
            row,
            n,
            hop,
          );
        } else {
          let xx = 0,
            yy = 0,
            xy = 0;
          for (let c = 0; c < tail.length; c++) {
            const x = tail[c],
              y = fresh[c];
            for (let j = 0; j < n; j++) {
              xx += x[j] * x[j];
              yy += y[j] * y[j];
              xy += x[j] * y[j];
            }
          }
          const factor = (4 * Math.max(0, Math.sqrt(xx * yy) - Math.max(0, xy))) / (xx + yy + 1e-30);
          for (let j = 0; j < n; j++) {
            const w = curve[j];
            const gain = 1 / Math.sqrt(1 - factor * w * (1 - w));
            for (let c = 0; c < tail.length; c++) {
              const t = tail[c][j];
              segment[c][j] = (t + (fresh[c][j] - t) * w) * gain;
            }
          }
          for (let c = 0; c < tail.length; c++) tail[c].set(fresh[c].subarray(n, n + hop));
        }
        segmentEnd = q;
      }
      const to = Math.min(end, segmentEnd);
      for (let c = 0; c < out.length; c++) out[c].set(segment[c].subarray(pointer - pos, to - pos), pointer - offset);
      pointer = to;
    }
    next = end;
  };
}
