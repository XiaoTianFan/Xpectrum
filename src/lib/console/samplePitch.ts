import { fft } from '../fft';
// A short hammer or a detuned partial can bias the period estimate.
// Refine it using the phase advance of the fundamental in two shifted
// Hann windows. A weak fundamental or inconsistent phase falls back to
// the time-domain estimate rather than inferring a missing component.
function refinePitch(input: Float32Array, first: number, end: number, rate: number, strong: number, hz: number) {
  const period = rate / hz;
  const stride = Math.min(Math.floor(0.03 * rate), Math.ceil(4 * period));
  const length = Math.min(
    Math.ceil((hz < 55 ? 0.26 : 0.1) * rate),
    Math.ceil(Math.max(8 * period, 0.048 * rate)),
    end - first - stride,
  );
  if (length < 5 * period) return hz;
  const start = Math.min(end - length - stride, strong + Math.round(0.036 * rate));
  const phase = (2 * Math.PI * hz) / rate;
  const cos = Math.cos(phase),
    sin = Math.sin(phase);
  const hann = (2 * Math.PI) / (length - 1),
    wc = Math.cos(hann),
    ws = Math.sin(hann);
  let c = 1,
    s = 0,
    u = 1,
    v = 0;
  let ax = 0,
    ay = 0,
    bx = 0,
    by = 0,
    total = 0;
  for (let i = 0; i < length; i++) {
    const w = 1 - u;
    const a = input[start + i] * w,
      b = input[start + i + stride] * w;
    ax += a * c;
    ay -= a * s;
    bx += b * c;
    by -= b * s;
    total += a * a + b * b;
    const x = c * cos - s * sin,
      y = u * wc - v * ws;
    s = s * cos + c * sin;
    c = x;
    v = v * wc + u * ws;
    u = y;
  }
  if (total < 1e-10 || Math.min(ax * ax + ay * ay, bx * bx + by * by) < length * total * 0.004) return hz;
  const angle = Math.atan2(ax * by - ay * bx, ax * bx + ay * by);
  const offset = (angle - phase * stride) / (2 * Math.PI);
  const refined = hz + ((offset - Math.round(offset)) * rate) / stride;
  return Math.abs(refined - hz) < 0.018 * hz ? refined : hz;
}

// Cumulative mean normalized difference with parabolic refinement. Require
// agreement across multiple high-energy windows to avoid naming noise.
function periodPitch(input: Float32Array, start: number, end: number, rate: number, strong: number) {
  const stride = Math.max(1, Math.floor(rate / 12000)),
    sr = rate / stride;
  const n = Math.min(Math.floor(sr * 0.042), Math.floor((end - start) / stride / 2));
  if (n < sr / 120) return;
  const maxLag = Math.min(n - 1, Math.ceil(sr / 32)),
    minLag = Math.max(2, Math.floor(sr / 1600));
  const difference = new Float64Array(maxLag + 1);
  const candidates: number[] = [];
  const x = new Float64Array(2 * n);
  for (const sec of [0, 0.018, 0.045, 0.08, 0.135]) {
    const offset = Math.max(start, Math.min(end - 2 * n * stride, Math.round(strong + sec * rate)));
    for (let i = 0; i < 2 * n; i++) {
      let sum = 0;
      for (let j = 0; j < stride; j++) sum += input[offset + i * stride + j];
      x[i] = sum / stride;
    }
    let running = 0;
    difference[0] = 1;
    for (let lag = 1; lag <= maxLag; lag++) {
      let delta = 0;
      for (let i = 0; i < n; i++) {
        const d = x[i] - x[i + lag];
        delta += d * d;
      }
      running += delta;
      difference[lag] = running > 1e-10 ? (delta * lag) / running : 1;
      if (
        lag > minLag &&
        difference[lag - 1] < 0.16 &&
        difference[lag - 1] < difference[lag] &&
        difference[lag - 2] >= difference[lag - 1]
      ) {
        const z = difference[lag - 2] - 2 * difference[lag - 1] + difference[lag];
        const refined = lag - 1 + (0.5 * (difference[lag - 2] - difference[lag])) / Math.max(z, 1e-12);
        // Fit several periods at the original rate so high notes do
        // not inherit a pitch bias from the coarser lag grid.
        const cycles = Math.max(1, Math.min(5, Math.floor((n - 2) / refined)));
        const center = Math.round(refined * cycles * stride);
        let before = 0,
          here = 0,
          after = 0;
        const count = Math.min(n * stride, end - offset - center - 1);
        for (let i = offset; i < offset + count; i++) {
          const v = input[i],
            k = i + center;
          before += (v - input[k - 1]) ** 2;
          here += (v - input[k]) ** 2;
          after += (v - input[k + 1]) ** 2;
        }
        const correction = (0.5 * (before - after)) / Math.max(before - 2 * here + after, 1e-12);
        candidates.push(Math.abs(correction) < 1 ? (rate * cycles) / (center + correction) : sr / refined);
        break;
      }
    }
  }
  if (candidates.length < 3) return;
  candidates.sort((a, b) => a - b);
  const median = candidates[Math.floor(candidates.length / 2)];
  if (candidates.filter((c) => Math.abs(Math.log2(c / median)) < 0.035).length >= 3)
    return refinePitch(input, start, end, rate, strong, median);
}

// A narrow spectral peak can still be a noisy transient. Require a
// repeatable waveform at the proposed period before assigning a new root.
function repeats(input: Float32Array, first: number, end: number, rate: number, strong: number, hz: number) {
  const period = rate / hz;
  if (end - first < period * 3.25) return false;
  const jump = Math.floor(period);
  const mix = period - jump;
  const n = Math.min(Math.ceil(0.11 * rate), end - first - jump - 1);
  const at = Math.max(first, Math.min(end - jump - 1 - n, strong + Math.round(rate * 0.044)));
  let xy = 0,
    xx = 0,
    yy = 0;
  for (let i = at; i < at + n; i++) {
    const x = input[i],
      y = input[i + jump] * (1 - mix) + input[i + jump + 1] * mix;
    xx += x * x;
    yy += y * y;
    xy += x * y;
  }
  return xy > 0.68 * Math.sqrt(xx * yy) && xx > 1e-8 && yy > 1e-8;
}
// Pitch cross-check for bright sources, missing fundamentals and very
// high notes. Look for partials that lie on the same harmonic series.
// Use the sustain just beyond the loudest attack. Downsample only high
// rates, keeping the full piano range away from the Nyquist edge.
const falloff = Float64Array.from({ length: 17 }, (_, i) => (i ? i ** -0.18 : 0));
function harmonicPitch(input: Float32Array, first: number, end: number, rate: number, strong: number, delay: number) {
  const stride = Math.max(1, Math.floor(rate / 19200));
  const sr = rate / stride;
  const size = 2 ** Math.round(Math.log2(sr * 0.135));
  const count = Math.min(size, Math.floor((end - first) / stride));
  if (count < sr * 0.063) return;
  const at = Math.max(first, Math.min(end - count * stride, strong + Math.floor(delay * rate)));
  const re = new Float64Array(size),
    im = new Float64Array(size);
  for (let i = 0; i < count; i++) {
    let x = 0;
    for (let j = 0; j < stride; j++) x += input[at + i * stride + j];
    re[i] = x * (1 - Math.cos((2 * Math.PI * i) / (count - 1)));
  }
  fft(re, im);
  let power = 0,
    max = 0;
  for (let i = 0; i < size / 2; i++) {
    const p = re[i] ** 2 + im[i] ** 2;
    power += p;
    max = Math.max(max, p);
    re[i] = p;
  }
  if (power < 1e-8 || max < (power * 0.065 * count) / size) return;
  const bin = sr / size;
  const peaks: { hz: number; amp: number }[] = [];
  for (let i = 2; i < size / 2 - 1; i++) {
    const a = re[i - 1],
      b = re[i],
      c = re[i + 1];
    if (b < max * 0.002 || b <= a || b < c) continue;
    const x = Math.log(Math.max(a / b, 1e-10)),
      y = Math.log(Math.max(c / b, 1e-10));
    const hz = bin * (i + (0.5 * (x - y)) / (x + y));
    if (hz > 23) peaks.push({ hz, amp: Math.sqrt(b / max) });
  }
  peaks.sort((a, b) => b.amp - a.amp);
  if (peaks.length > 24) peaks.length = 24;
  if (!peaks.length) return;
  const strongest = peaks[0];
  const maxHz = Math.min(sr * 0.46, 4600);
  // The strongest partial may be a high harmonic of a weak or absent
  // fundamental. Test its submultiples and give only one peak per
  // harmonic a vote. A single unsupported subharmonic cannot win.
  const weights = new Float64Array(17);
  const partials = new Float64Array(17);
  let best = 0,
    freq = 0;
  for (let div = 1; div <= Math.min(16, strongest.hz / 24); div++) {
    const candidate = strongest.hz / div;
    if (candidate > maxHz) continue;
    weights.fill(0);
    for (const { hz, amp } of peaks) {
      const harmonic = Math.round(hz / candidate);
      if (harmonic < 1 || harmonic > 16) continue;
      const error = Math.abs(hz - candidate * harmonic);
      const width = Math.min(candidate * 0.29, Math.max(bin * 1.15, hz * 0.023));
      if (error > width) continue;
      const w = amp * (1 - 0.4 * (error / width) ** 2);
      if (w > weights[harmonic]) {
        weights[harmonic] = w;
        partials[harmonic] = hz / harmonic;
      }
    }
    let score = 0,
      sum = 0,
      w = 0,
      n = 0;
    for (let j = 1; j < weights.length; j++)
      if (weights[j]) {
        score += weights[j] * falloff[j];
        sum += weights[j] * partials[j];
        w += weights[j];
        n++;
      }
    if (div > 1 && n < 3 && !weights[1]) continue;
    if (score > best) {
      best = score;
      freq = weights[1] > 0.25 ? partials[1] : sum / w;
    }
  }
  if (!freq || best < 0.95) return;
  return freq;
}
export function pitch(input: Float32Array, first: number, end: number, rate: number, strong: number) {
  const base = periodPitch(input, first, end, rate, strong);
  const note = harmonicPitch(input, first, end, rate, strong, 0);
  if (!note || (base && Math.abs(Math.log2(base / note)) < 0.035)) return base;
  // Only replace an accepted period when both spectra and a time-domain
  // check support the alternative. Uncertain regions retain manual roots.
  const later = harmonicPitch(input, first, end, rate, strong, 0.09);
  if (
    later &&
    Math.abs(Math.log2(note / later)) < 0.035 &&
    repeats(input, first, end, rate, strong, (note + later) * 0.5)
  )
    return refinePitch(input, first, end, rate, strong, (note + later) * 0.5);
  // A brass or reed attack can be noisy for the entire first analysis.
  if (!base && end - strong > rate * 0.32) {
    const sustain = periodPitch(input, strong + Math.round(rate * 0.12), end, rate, strong + Math.round(rate * 0.16));
    if (sustain) return sustain;
  }
  return base;
}
