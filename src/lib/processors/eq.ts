import { inverseFft } from '../fft';
import { portableConvolution, type Convolution } from './convolution';

export const shapes = {
  bell: 'Bell',
  lowShelf: 'Low shelf',
  highShelf: 'High shelf',
  highpass: 'Low cut',
  lowpass: 'High cut',
  notch: 'Notch',
};
export type Shape = keyof typeof shapes;
type BandDefaults = { type: Shape; hz: number; q: number };
export type Band = BandDefaults & { gain: number; enabled: boolean; initial?: BandDefaults };
export type EQ = { kind: 'eq'; phase: 'low' | 'linear'; amount: number; bands: Band[] };
export const hasGain = (type: Shape) => type === 'bell' || type === 'lowShelf' || type === 'highShelf';
export const eqMaxHz = (rate: number) => Math.min(24000, Math.floor(rate * 0.49));
export const defaultEQ = (rate: number): EQ => ({
  kind: 'eq',
  phase: 'low',
  amount: 100,
  bands: [80, 320, 1200, 4000, 12000].map((f, i) => ({
    type: i === 0 ? 'lowShelf' : i === 4 ? 'highShelf' : 'bell',
    hz: Math.round(f * Math.min(1, eqMaxHz(rate) / 15000)),
    enabled: true,
    gain: 0,
    q: i === 0 || i === 4 ? 0.71 : 1,
  })),
});

// Audio EQ Cookbook biquads in normalized [b0,b1,b2,a1,a2] order.
// Bell and shelf amount scales dB. Cuts and notches interpolate with unity.
export function coefficients(eq: EQ, rate: number): number[][] {
  if (!eq.amount) return [];
  const mix = eq.amount / 100;
  const filters: number[][] = [];
  for (const { type, gain, hz, q, enabled } of eq.bands) {
    if (!enabled || (hasGain(type) && !gain)) continue;
    const w = (2 * Math.PI * Math.min(hz, eqMaxHz(rate))) / rate;
    const c = Math.cos(w),
      alpha = Math.sin(w) / (2 * q);
    const a = 10 ** ((gain * mix) / 40);
    const u = a + 1,
      v = a - 1,
      t = 2 * Math.sqrt(a) * alpha;
    let raw: number[];
    switch (type) {
      case 'bell':
        raw = [1 + alpha * a, -2 * c, 1 - alpha * a, 1 + alpha / a, -2 * c, 1 - alpha / a];
        break;
      case 'lowShelf':
        raw = [
          a * (u - v * c + t),
          2 * a * (v - u * c),
          a * (u - v * c - t),
          u + v * c + t,
          -2 * (v + u * c),
          u + v * c - t,
        ];
        break;
      case 'highShelf':
        raw = [
          a * (u + v * c + t),
          -2 * a * (v + u * c),
          a * (u + v * c - t),
          u - v * c + t,
          2 * (v - u * c),
          u - v * c - t,
        ];
        break;
      case 'highpass':
        raw = [(1 + c) / 2, -1 - c, (1 + c) / 2, 1 + alpha, -2 * c, 1 - alpha];
        break;
      case 'lowpass':
        raw = [(1 - c) / 2, 1 - c, (1 - c) / 2, 1 + alpha, -2 * c, 1 - alpha];
        break;
      case 'notch':
        raw = [1, -2 * c, 1, 1 + alpha, -2 * c, 1 - alpha];
        break;
    }
    const [b0, b1, b2, a0, a1, a2] = raw;
    const m = hasGain(type) ? 1 : mix;
    filters.push([
      (b0 * m + a0 * (1 - m)) / a0,
      (b1 * m + a1 * (1 - m)) / a0,
      (b2 * m + a2 * (1 - m)) / a0,
      a1 / a0,
      a2 / a0,
    ]);
  }
  return filters;
}

export function magnitude(filters: number[][], hz: number, rate: number) {
  const w = (2 * Math.PI * hz) / rate,
    c = Math.cos(w),
    s = Math.sin(w);
  let power = 1;
  for (const [b0, b1, b2, a1, a2] of filters) {
    const re = b1 + (b0 + b2) * c,
      im = (b0 - b2) * s;
    const dr = a1 + (1 + a2) * c,
      di = (1 - a2) * s;
    power *= (re * re + im * im) / (dr * dr + di * di);
  }
  return Math.sqrt(power);
}

export function equalize(planes: Float32Array[], rate: number, eq: EQ, planner: Convolution = portableConvolution) {
  const filters = coefficients(eq, rate);
  if (!filters.length) return;
  if (eq.phase === 'linear') return linearPhase(planes, rate, filters, planner);
  // Match the live cascade with one rounding to the output format.
  // Process two sections together to avoid an intermediate memory pass.
  const block = new Float64Array(2048);
  for (const data of planes) {
    const state = new Float64Array(filters.length * 2);
    for (let start = 0; start < data.length; start += block.length) {
      const count = Math.min(data.length - start, block.length);
      block.set(data.subarray(start, start + count));
      for (let j = 0; j < filters.length; j += 2) {
        const [b0, b1, b2, a1, a2] = filters[j];
        let z1 = state[2 * j],
          z2 = state[2 * j + 1];
        if (j + 1 < filters.length) {
          const [p0, p1, p2, q1, q2] = filters[j + 1];
          let u1 = state[2 * j + 2],
            u2 = state[2 * j + 3];
          for (let i = 0; i < count; i++) {
            const x = block[i],
              y = b0 * x + z1;
            z1 = b1 * x - a1 * y + z2;
            z2 = b2 * x - a2 * y;
            const z = p0 * y + u1;
            u1 = p1 * y - q1 * z + u2;
            u2 = p2 * y - q2 * z;
            block[i] = z;
          }
          if (Math.abs(u1) + Math.abs(u2) < 1e-32) u1 = u2 = 0;
          state[2 * j + 2] = u1;
          state[2 * j + 3] = u2;
        } else {
          for (let i = 0; i < count; i++) {
            const x = block[i],
              y = b0 * x + z1;
            z1 = b1 * x - a1 * y + z2;
            z2 = b2 * x - a2 * y;
            block[i] = y;
          }
        }
        if (Math.abs(z1) + Math.abs(z2) < 1e-32) z1 = z2 = 0;
        state[2 * j] = z1;
        state[2 * j + 1] = z2;
      }
      data.set(block.subarray(0, count), start);
    }
  }
}

// The linear-phase kernel must be long enough to resolve the nearest
// pole (or zero for cuts). Unit-circle notch zeros also need their exact
// center restored after tapering the impulse.
function resolution(filters: number[][], rate: number) {
  const points: { hz: number; span: number }[] = [],
    anchors: number[] = [];
  for (const [b0, b1, b2, a1, a2] of filters) {
    const notch = Math.abs(b2 - b0) < 1e-13 && Math.abs(b1) < 2 * b0 - 1e-13;
    // Bells and notches share the center term. Resolve even a very
    // wide notch close to the origin, where mirroring can blur its dip.
    if (Math.abs(a1 - b1) < 1e-12 && Math.abs(a1) < 1 + a2) {
      const hz = (Math.acos(-a1 / (1 + a2)) * rate) / (2 * Math.PI);
      anchors.push(hz);
      if (notch) points.push({ hz, span: (160 * rate) / Math.min(hz, rate / 2 - hz) });
    }
    function roots(p: number, q: number, pole: boolean) {
      const d = (p * p) / 4 - q;
      function record(r: number, angle: number) {
        // A double zero at DC or Nyquist is smooth in magnitude.
        if (!pole && Math.abs(1 - r) < 1e-9) return;
        const span = (pole && notch ? 136 : 44) / Math.max(1e-8, Math.abs(Math.log(r)));
        points.push({ hz: (angle * rate) / (2 * Math.PI), span });
      }
      if (d < 0) record(Math.sqrt(q), Math.acos((-0.5 * p) / Math.sqrt(q)));
      else
        for (const root of [-p / 2 + Math.sqrt(d), -p / 2 - Math.sqrt(d)])
          record(Math.abs(root), root < 0 ? Math.PI : 0);
    }
    roots(a1, a2, true);
    if (!notch) roots(b1 / b0, b2 / b0, false);
  }
  const length = (required: number) => 2 ** Math.ceil(Math.log2(Math.max(2048, required)));
  const full = Math.max(0, ...points.map((p) => p.span));
  let n = length(full),
    factor = 1,
    lowN = 0;
  if (n > 65536) {
    // Refine the lowest octave(s) on a separate grid. Only the small
    // difference below the split will run at the lower rate.
    for (let d = 4; d <= 512; d *= 2) {
      let main = 256 * d;
      for (const p of points) if (p.hz > (0.1 * rate) / d) main = Math.max(main, p.span);
      const hi = length(main),
        lo = length(full / d);
      if (hi + lo < n + lowN) {
        n = hi;
        lowN = lo;
        factor = d;
      }
    }
  }
  return { n: Math.min(n, 262144), factor, lowN: Math.min(lowN, 262144), anchors };
}

function responseCurve(rate: number, n: number, get: (f: number) => number, anchors: number[]) {
  // Keep the long tails of sharp bass corrections bounded even for
  // zeros extremely close to the unit circle.
  const radius = Math.min(n / 4, Math.round(rate * 4.8));
  const response = new Float64Array(n),
    im = new Float64Array(n);
  for (let i = 0; i <= n / 2; i++) response[i] = get((i * rate) / n);
  for (let i = 1; i < n / 2; i++) response[n - i] = response[i];
  inverseFft(response, im);
  for (let i = 1; i <= n / 2; i++) {
    const w = i <= radius / 2 ? 1 : i >= radius ? 0 : 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / radius);
    response[n - i] = response[i] *= w;
  }
  // Project tapered response back to the requested centers. Recheck
  // nearby filters after a pass, since their main lobes can overlap.
  const centers = Array.from(new Set(anchors));
  for (let pass = 0; pass < (centers.length > 1 ? 2 : 1); pass++)
    for (const hz of centers) {
      const a = (2 * Math.PI * hz) / rate;
      let residual = get(hz) - response[0],
        weight = 1;
      im[0] = 1;
      for (let i = 1; i < radius; i++) {
        const c = Math.cos(a * i);
        im[i] = c * (0.5 + 0.5 * Math.cos((Math.PI * i) / radius));
        residual -= 2 * response[i] * c;
        weight += 2 * im[i] * c;
      }
      if (Math.abs(residual) < 1e-9) continue;
      const scale = residual / weight;
      response[0] += scale;
      for (let i = 1; i < radius; i++) response[n - i] = response[i] += im[i] * scale;
    }

  return response;
}

// Pack a pair of channels, preserving the original left halo of each
// block before overwriting it. Discard both wrapped ends of the result.
function convolve(planner: Convolution, planes: Float32Array[], response: Float64Array) {
  const n = response.length,
    radius = n / 4,
    step = n / 2;
  const filter = planner(response);
  const { re, im } = filter;
  const data = [re, im];
  for (let first = 0; first < planes.length; first += 2) {
    const pair = planes.slice(first, first + 2);
    const saved = pair.map(() => new Float32Array(radius));
    for (let pos = 0; pos < pair[0].length; pos += step) {
      re.fill(0);
      im.fill(0);
      let active = 0;
      const count = Math.min(step, pair[0].length - pos);
      for (let c = 0; c < pair.length; c++) {
        const frame = data[c];
        frame.set(saved[c]);
        frame.set(pair[c].subarray(pos, pos + step + radius), radius);
        if (count === step) saved[c].set(pair[c].subarray(pos + step - radius, pos + step));
        // Include both halos so decays cross a silent block boundary.
        // An entirely empty input must not receive FFT rounding noise
        // from the other channel packed in the same complex transform.
        let i = pos ? 0 : radius;
        while (i < n && frame[i] === 0) i++;
        if (i < n) active |= 1 << c;
      }
      if (!active) continue;
      filter.run();
      for (let c = 0; c < pair.length; c++)
        if (active & (1 << c)) pair[c].set(data[c].subarray(radius, radius + count), pos);
    }
  }
}

// Preserve the analysis halo outside both endpoints. The correction
// occupies only the lower 22% of this grid, leaving a generous guard
// band for the symmetric Blackman-Harris analysis and synthesis kernels.
function lowRate(d: number, planner: Convolution) {
  const half = 16,
    len = 2 * half * d;
  const w = Float64Array.from({ length: len }, (_, i) => {
    const a = Math.PI * (i / d - half),
      t = a / half;
    return a === 0
      ? 1
      : (Math.sin(a) / a) * (0.35875 + 0.48829 * Math.cos(t) + 0.14128 * Math.cos(2 * t) + 0.01168 * Math.cos(3 * t));
  });
  if (planner.split) return planner.split(d, w);
  function down(x: Float32Array) {
    const y = new Float32Array(Math.ceil(x.length / d) + 2 * half);
    for (let j = 0; j < y.length; j++) {
      const start = (j - 2 * half) * d;
      let sum = 0;
      for (let i = Math.max(0, -start), end = Math.min(len, x.length - start); i < end; i++) sum += x[start + i] * w[i];
      y[j] = sum / d;
    }
    return y;
  }
  function add(x: Float32Array, low: Float32Array) {
    for (let i = 0; i < x.length; i++) {
      const first = Math.floor(i / d);
      let sum = 0;
      for (let k = 0, j = i % d; k < 2 * half; k++, j += d) sum += low[first + 2 * half - k] * w[j];
      x[i] += sum;
    }
  }
  return { down, add };
}
function linearPhase(planes: Float32Array[], rate: number, filters: number[][], planner: Convolution) {
  const { n, factor, lowN, anchors } = resolution(filters, rate);
  const gain = (f: number) => magnitude(filters, f, rate);
  if (!lowN) return convolve(planner, planes, responseCurve(rate, n, gain, anchors));
  // A complementary, smooth partition avoids imposing a crossover
  // on the original signal. Only an additive correction is resampled.
  const lowRateHz = rate / factor;
  const base = gain(lowRateHz * 0.22);
  function weight(f: number) {
    if (f >= 0.22 * lowRateHz) return 0;
    if (f <= 0.1 * lowRateHz) return 1;
    const t = (0.22 - f / lowRateHz) / 0.12;
    return t ** 5 * (126 - 420 * t + 540 * t * t - 315 * t ** 3 + 70 * t ** 4);
  }
  const low = (f: number) => weight(f) * (gain(f) - base);
  const high = (f: number) => base + (1 - weight(f)) * (gain(f) - base);
  const bank = lowRate(factor, planner);
  const correction = planes.map(bank.down);
  convolve(
    planner,
    correction,
    responseCurve(
      lowRateHz,
      lowN,
      low,
      anchors.filter((f) => weight(f) > 0),
    ),
  );
  convolve(
    planner,
    planes,
    responseCurve(
      rate,
      n,
      high,
      anchors.filter((f) => weight(f) < 1),
    ),
  );
  for (let j = 0; j < planes.length; j++) bank.add(planes[j], correction[j]);
}
