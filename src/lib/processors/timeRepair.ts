import type { SampleSpan } from '../dsp/audition';
import { BINS as B, WINDOW_SIZE as N, HOP_SIZE as H, type Kernel } from '../dsp/kernel';
import { Frames, batchSize, type Spectrum } from './frames';
import { GapPredictor } from './inpaint';

const wrap = (x: number) => x - 2 * Math.PI * Math.round(x / (2 * Math.PI));

// Track the measured phase advance of each partial. Lock compatible
// estimates to the far phase, distributing the small wrapped error over
// the gap. Unrelated sounds retain their own pitches and fade separately.
function oscillator(a: Spectrum, b: Spectrum, c: Spectrum, d: Spectrum, hops: number) {
  const re = new Float64Array(B + 1),
    im = new Float64Array(B + 1);
  const u = new Float64Array(B + 1),
    v = new Float64Array(B + 1);
  const left = new Float64Array(B + 1),
    right = new Float64Array(B + 1);
  for (let k = 0; k <= B; k++) {
    const p = Math.atan2(b.i[k], b.r[k]),
      q = c ? Math.atan2(c.i[k], c.r[k]) : 0;
    let step = p - Math.atan2(a.i[k], a.r[k]);
    const other = d ? Math.atan2(d.i[k], d.r[k]) - q : 0;
    const l = Math.hypot(b.r[k], b.i[k]),
      r = c ? Math.hypot(c.r[k], c.i[k]) : 0;
    if (Math.abs(wrap(other - step)) < 0.25 && Math.min(l, r) > 0.25 * Math.max(l, r)) {
      step += wrap(q - p - step * hops) / hops;
      right[k] = r;
    }
    left[k] = l;
    re[k] = Math.cos(p);
    im[k] = Math.sin(p);
    u[k] = Math.cos(step);
    v[k] = Math.sin(step);
  }
  return { re, im, u, v, left, right };
}

function advance(o: ReturnType<typeof oscillator>, out: Spectrum, weight: number, far: number, reverse: boolean) {
  const { re, im, u, v, left, right } = o;
  for (let k = 0; k <= B; k++) {
    const r = re[k],
      i = im[k];
    if (reverse) {
      re[k] = r * u[k] + i * v[k];
      im[k] = i * u[k] - r * v[k];
    } else {
      re[k] = r * u[k] - i * v[k];
      im[k] = i * u[k] + r * v[k];
    }
    if (reverse && right[k]) continue;
    const amp = left[k] * weight + right[k] * far;
    out.r[k] += re[k] * amp;
    out.i[k] += im[k] * amp;
  }
}

function bridge(x: Float32Array, start: number, end: number, low: number, high: number, ar: GapPredictor) {
  const z = ar.predict(x, start, end, low, high);
  if (!z) return false;
  let peak = 0;
  for (let i = Math.max(low, start - 256); i < start; i++) peak = Math.max(peak, Math.abs(x[i]));
  for (let i = end; i < Math.min(high, end + 256); i++) peak = Math.max(peak, Math.abs(x[i]));
  for (let j = 0; j < end - start; j++) if (!(Math.abs(z[j]) <= 1.75 * peak + 1e-9)) return false;
  x.set(z.subarray(0, end - start), start);
  return true;
}

// Search actual nearby waveform only when the synthesized flanks don't
// explain the observed sound. Match *both* sides so a good attack cannot
// hide a bad release. A final two-term fit estimates gain and fractional
// delay from the waveform and its derivative.
function patch(
  x: Float32Array,
  y: Float32Array,
  start: number,
  end: number,
  low: number,
  high: number,
  rate: number,
  score: number,
) {
  const n = end - start;
  const size = Math.min(Math.round(0.004 * rate), start - low, high - end);
  if (size < 32 || n > 0.07 * rate || score < 1e-5) return false;
  const radius = Math.min(8192, Math.round(0.085 * rate));
  const stride = Math.max(1, Math.floor(size / 48));
  let best = 0,
    anchor = 0;
  const a = start - size,
    b = end;
  let xx = 0;
  for (let j = 0; j < size; j += stride) xx += x[a + j] ** 2 + x[b + j] ** 2;
  if (!xx) return false;
  for (const [from, to] of [
    [Math.max(low + size + 1, start - radius), start - n - size - 1],
    [end + size + 1, Math.min(high - n - size - 1, start + radius)],
  ]) {
    for (let s = from; s <= to; s++) {
      let xy = 0,
        yy = 0;
      for (let j = 0; j < size; j += stride) {
        const u = x[s - size + j],
          v = x[s + n + j];
        xy += x[a + j] * u + x[b + j] * v;
        yy += u * u + v * v;
      }
      const match = (xy * xy) / (xx * yy + 1e-30);
      if (match > best && Math.abs(xy) <= yy * 3 && Math.abs(xy) >= yy * 0.33) {
        best = match;
        anchor = s;
      }
    }
  }
  if (best < 0.8) return false;
  let uu = 0,
    vv = 0,
    uv = 0,
    xu = 0,
    xv = 0,
    peak = 0;
  xx = 0;
  for (const at of [a, b])
    for (let j = 0; j < size; j++) {
      const i = at + j,
        h = i + anchor - start;
      const u = x[h],
        v = (x[h + 1] - x[h - 1]) * 0.5;
      uu += u * u;
      vv += v * v;
      uv += u * v;
      xu += x[i] * u;
      xv += x[i] * v;
      xx += x[i] * x[i];
      peak = Math.max(peak, Math.abs(x[i]));
    }
  const det = uu * vv - uv * uv;
  if (det <= 1e-24) return false;
  const gain = (xu * vv - xv * uv) / det,
    shift = (xv * uu - xu * uv) / det;
  const cost = 1 - (xu * gain + xv * shift) / xx;
  if (cost > Math.min(0.2, score) || Math.abs(shift) > 0.65 * Math.abs(gain)) return false;
  for (let j = 0; j < n; j++) if (Math.abs(gain * x[anchor + j]) > peak * 1.5) return false;
  for (let j = 0; j < n; j++) {
    const i = j + anchor;
    y[j + start] = gain * x[i] + shift * (x[i + 1] - x[i - 1]) * 0.5;
  }
  return true;
}

// Cap excessive energy carried into a pause from a more distant, louder
// spectral anchor. Never boost a quiet estimate to match a transient.
function limitContinuation(
  x: Float32Array,
  y: Float32Array,
  rate: number,
  start: number,
  end: number,
  low: number,
  high: number,
) {
  const cap = (edge: number, dir: number, available: number) => {
    const k = Math.min(available, Math.round(rate * 0.008), Math.floor((end - start) / 2));
    if (k < 32) return 1;
    let known = 0,
      restored = 0;
    for (let j = 0; j < k; j++) {
      known += x[edge - dir * (j + 1)] ** 2;
      restored += y[edge + dir * j] ** 2;
    }
    return Math.min(1, Math.sqrt((2 * known) / (restored + 1e-20)));
  };
  const left = cap(start, 1, start - low),
    right = cap(end - 1, -1, high - end);
  if (left === 1 && right === 1) return;
  for (let j = start; j < end; j++) {
    const t = (j - start) / (end - start);
    y[j] *= left + (right - left) * t * t * (3 - 2 * t);
  }
}

export function repairTime(
  x: Float32Array,
  rate: number,
  spans: SampleSpan[],
  strength: number,
  progress: (n: number) => void,
  kernel?: Kernel,
) {
  const y = x.slice();
  const short = Math.min(256, Math.round(0.005 * rate));
  const ar = new GapPredictor(rate, short);
  let frames: Frames;
  if (!spans.length || (spans.length === 1 && spans[0].end - spans[0].start === x.length))
    throw Error('No surrounding audio to reconstruct from. Select a smaller region.');
  for (const [index, { start, end }] of spans.entries()) {
    const low = spans[index - 1]?.end ?? 0,
      high = spans[index + 1]?.start ?? x.length;
    const n = end - start;
    if (n > 16 || !bridge(y, start, end, low, high, ar)) {
      const origin = start - B,
        hops = Math.ceil((n + N) / H),
        last = origin + hops * H;
      const fromLeft = origin - B - H >= low,
        fromRight = last + B + H <= high;
      if (fromLeft || fromRight) {
        frames ??= new Frames(kernel);
        const { bins } = frames;
        const read = (at: number) => {
          frames.read(x, at, 2);
          return bins.slice(0, 2).map(({ r, i }) => ({ r: r.slice(), i: i.slice() }));
        };
        const l = fromLeft ? read(origin - H) : null,
          r = fromRight ? read(last) : null;
        const forward = l ? oscillator(l[0], l[1], r?.[0], r?.[1], hops) : null;
        const backward = r ? oscillator(r[1], r[0], l?.[1], l?.[0], hops) : null;
        if (backward) {
          // A backwards oscillator is seeded at the right anchor. Evolve
          // it to the first frame once, then update it in forward order.
          for (let k = 0; k <= B; k++) {
            const t = hops * Math.atan2(backward.v[k], backward.u[k]);
            const re = backward.re[k],
              im = backward.im[k];
            backward.re[k] = re * Math.cos(t) - im * Math.sin(t);
            backward.im[k] = im * Math.cos(t) + re * Math.sin(t);
          }
        }
        const margin = Math.round(rate * 0.004);
        const begin = Math.max(low, start - margin),
          finish = Math.min(high, end + margin);
        const render = n < rate * 0.1 ? new Float32Array(finish - begin) : y;
        const offset = render === y ? 0 : begin;
        if (render === y) y.fill(0, start, end);
        for (let at = 1; at < hops; at += batchSize) {
          const count = Math.min(batchSize, hops - at);
          for (let j = 0; j < count; j++) {
            const out = bins[j];
            out.r.fill(0);
            out.i.fill(0);
            const w = !forward ? 1 : !backward ? 0 : 0.5 - 0.5 * Math.cos((Math.PI * (at + j)) / hops);
            if (forward) advance(forward, out, 1 - w, w, false);
            if (backward) advance(backward, out, w, 0, true);
            out.i[0] = out.i[B] = 0;
          }
          frames.add(
            render,
            origin + at * H - offset,
            count,
            render === y ? start : 0,
            render === y ? end : render.length,
          );
          progress((index + at / hops) / spans.length);
        }
        if (render !== y) {
          let loss = 0,
            energy = 0;
          for (const [a, b] of [
            [begin, start],
            [end, finish],
          ])
            for (let j = a; j < b; j++) {
              loss += (x[j] - render[j - offset]) ** 2;
              energy += x[j] * x[j];
            }
          const score = loss / (energy + 1e-12);
          const found = patch(x, y, start, end, low, high, rate, score);
          if (!found && !(score > 0.18 && n <= short && bridge(y, start, end, low, high, ar)))
            y.set(render.subarray(start - offset, end - offset), start);
        }
      } else {
        // Neither flank contains two complete analysis frames. Mirror
        // only observed samples, even for inverted or disjoint repairs.
        const edge = (j: number, size: number) => {
          const u = j % (2 * size);
          return u < size ? u : 2 * size - 1 - u;
        };
        for (let j = 0; j < n; j++) {
          const a = start > low ? x[start - 1 - edge(j, start - low)] : 0;
          const b = end < high ? x[end + edge(n - 1 - j, high - end)] : 0;
          const w = start === low ? 1 : end === high ? 0 : (j + 1) / (n + 1);
          y[start + j] = a + (b - a) * w;
        }
      }
      limitContinuation(x, y, rate, start, end, low, high);
      const shoulder = Math.min(24, short, Math.floor(n / 4));
      if (shoulder) {
        bridge(y, start, start + shoulder, low, end, ar);
        bridge(y, end - shoulder, end, start, high, ar);
      }
    }
    if (strength < 100) for (let i = start; i < end; i++) y[i] = x[i] + ((y[i] - x[i]) * strength) / 100;
    progress((index + 1) / spans.length);
  }
  return y;
}
