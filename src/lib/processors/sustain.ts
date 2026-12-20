// Pitch-synchronous continuation of voiced and instrumental gaps. Both
// flanks have to support the pitch *and* the shape of the same cycle.
// Keep the spectral / nearby waveform estimate if the evidence is weak.
const clamp = (x: number) => Math.max(0, Math.min(1, x));
const wrap = (x: number) => x - Math.round(x);
const parabolic = (a: number, b: number, c: number) => {
  const curvature = 2 * b - a - c;
  return curvature > 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (c - a)) / curvature)) : 0;
};

// The first pass compares sparse samples on a fine lag grid to avoid
// mistaking a multiple of a bright note's period for the fundamental.
// Only nearly exact repeats qualify for the longer, sub-bass search.
function period(x: Float32Array, edge: number, dir: number, available: number, rate: number) {
  const length = Math.min(Math.ceil(0.1 * rate), available);
  const step = Math.max(1, Math.round(rate / 48000)),
    stride = Math.max(1, Math.floor(rate / 8500));
  const min = Math.max(6, Math.round(0.00064 * rate));
  const max = Math.min(Math.floor((length - 8) / 1.8), Math.round(0.055 * rate));
  const size = (lag: number) => Math.min(length - lag, Math.max(Math.floor(rate * 0.007), lag));
  const score = (lag: number, spacing: number) => {
    let cross = 0,
      power = 0;
    const n = size(lag);
    for (let j = 0; j < n; j += spacing) {
      const a = x[edge + dir * j],
        b = x[edge + dir * (j + lag)];
      cross += a * b;
      power += a * a + b * b;
    }
    return (2 * cross) / (power + 1e-15);
  };
  let required = 0.57,
    at = 0;
  let prev = score(min - step, stride),
    curr = score(min, stride);
  for (let lag = min; lag <= max; ) {
    const distant = lag > 0.017 * rate;
    if (distant && required > 0.994) break;
    const inc = distant ? 6 * step : step;
    const next = score(lag + inc, distant ? 4 * stride : stride);
    if (curr > prev && curr >= next && curr > required && (!distant || curr > 0.96)) {
      at = lag;
      required = curr + Math.min(0.04, 0.7 * (1 - curr));
    }
    prev = curr;
    curr = next;
    lag += inc;
  }
  if (!at) return;
  let best = 0,
    lag = 0;
  const radius = at > 0.017 * rate ? 6 * step : step;
  for (let i = Math.max(2, at - radius); i <= Math.min(max, at + radius); i++) {
    const match = score(i, 1);
    if (match > best) {
      best = match;
      lag = i;
    }
  }
  if (best < 0.78) return;
  const delta = parabolic(score(lag - 1, 1), best, score(lag + 1, 1));
  // The lag estimate belongs at the midpoint of the two compared windows.
  return { samples: lag + delta, score: best, center: 0.5 * (lag + size(lag) - 1) };
}

// Sample observed cycles in phase coordinates. Invert the integral of
// a linearly changing frequency in cycles per sample. Overlap with the
// preceding cycle near the wrap so no value inside the hole is read.
function template(x: Float32Array, edge: number, dir: number, length: number, frequency: number, slope: number) {
  const offset = (cycles: number) =>
    (2 * cycles) / (frequency + Math.sqrt(Math.max(0, frequency * frequency + 2 * slope * dir * cycles)));
  const sample = (distance: number) => {
    const pos = Math.max(1, Math.min(length - 3, distance));
    const i = Math.floor(pos),
      t = pos - i;
    const a = x[edge + dir * (i - 1)],
      b = x[edge + dir * i],
      c = x[edge + dir * (i + 1)],
      d = x[edge + dir * (i + 2)];
    return b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (-a + 3 * b - 3 * c + d)));
  };
  return (phase: number) => {
    const f = phase - Math.floor(phase);
    const primary = sample(offset(1 - f));
    if (f <= 0.6) return primary;
    const z = (f - 0.6) * 2.5;
    return primary + z * z * (3 - 2 * z) * (sample(offset(2 - f)) - primary);
  };
}

// The right template runs backwards. Circular correlation resolves the
// fraction of a cycle left over after integrating both pitch estimates.
function align(left: ReturnType<typeof template>, right: ReturnType<typeof template>, predicted: number) {
  const n = 96;
  const x = new Float64Array(n),
    y = new Float64Array(n);
  let a = 0,
    b = 0;
  for (let j = 0; j < n; j++) {
    x[j] = left(j / n);
    y[j] = right(j / n);
    a += x[j] * x[j];
    b += y[j] * y[j];
  }
  const norm = 1 / Math.sqrt(a * b + 1e-28);
  const correlation = (j: number) => {
    let s = 0;
    for (let k = 0; k < n; k++) s += x[k] * y[(j - k + 2 * n) % n];
    return s * norm;
  };
  let best = -Infinity,
    at = 0;
  for (let j = 0; j < n; j++) {
    const score = correlation(j) - 0.1 * wrap(j / n - predicted) ** 2;
    if (score > best) {
      at = j;
      best = score;
    }
  }
  const score = correlation(at);
  const shift = parabolic(correlation(at - 1), score, correlation(at + 1));
  return { score, delta: wrap((at + shift) / n - predicted) };
}

// Return whether this continuation is strong enough to use a shorter
// join. Weak matches contribute at most a fraction of the prediction.
export function sustain(
  x: Float32Array,
  y: Float32Array,
  start: number,
  end: number,
  low: number,
  high: number,
  rate: number,
  loss: number,
) {
  const n = end - start;
  if (n < rate * 0.0015 || n > rate * 0.28 || loss < 1e-5 || Math.min(start - low, high - end) < rate * 0.015)
    return false;
  const l = period(x, start - 1, -1, start - low, rate);
  if (!l) return false;
  const r = period(x, end, 1, high - end, rate);
  if (!r) return false;
  const drift = Math.abs(Math.log(l.samples / r.samples));
  const long = n > rate * 0.095;
  if (drift > 0.21) return false;
  if ((Math.max(l.samples, r.samples) > rate * 0.018 || long) && (drift > 0.04 || Math.min(l.score, r.score) < 0.94))
    return false;
  const slope = (1 / r.samples - 1 / l.samples) / (n + 1 + l.center + r.center);
  const fl = 1 / l.samples + slope * l.center,
    fr = 1 / r.samples - slope * r.center;
  const left = template(x, start - 1, -1, start - low, fl, slope),
    right = template(x, end, 1, high - end, fr, slope);
  const cycles = (n + 1) * 0.5 * (fl + fr);
  const match = align(left, right, cycles);
  if (match.score < 0.7 || Math.abs(match.delta) > 0.22 * cycles) return false;
  if (long && (match.score < 0.95 || Math.abs(match.delta) > 0.14)) return false;
  const quality = Math.min(l.score, r.score, match.score);
  // Compare periodic mismatch with the existing estimate's squared
  // error on known audio. A partial cycle alone is weaker evidence.
  const uncertainty = (2 - l.score - r.score) / 2 + 0.3 * (1 - match.score) + 0.002;
  const weight =
    clamp((quality - 0.65) * 4) *
    clamp((1.4 * loss) / uncertainty) *
    clamp(cycles * 1.35 + Math.max(0, quality - 0.95) * 20);
  if (weight < 0.05) return false;
  for (let j = 0; j < n; j++) {
    const t = (j + 1) / (n + 1);
    const phase = (cycles + match.delta) * t + (n + 1) * 0.5 * (fl - fr) * t * (1 - t);
    const w = t * t * (3 - 2 * t);
    const v = (1 - w) * left(phase) + w * right(cycles + match.delta - phase);
    y[start + j] += weight * (v - y[start + j]);
  }
  return weight > 0.8 && quality > 0.94;
}
