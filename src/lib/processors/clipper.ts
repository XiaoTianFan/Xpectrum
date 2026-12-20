import { portableOversampler, residual, type Oversampler } from './oversample';
import { constrain, scalarDetector, type Detector } from './trueCeiling';
import { peakTrace } from './dynamics';

export type Clipper = {
  kind: 'clipper';
  ceiling: number;
  truePeak: boolean;
  soft: boolean;
  knee: number;
  oversample: boolean;
};

const db = (x: number) => 20 * Math.log10(x);

// Only filter the change made by clipping. The original signal passes
// untouched through quiet sections, with no latency or passband loss.
export function clip(
  planes: Float32Array[],
  rate: number,
  opt: Clipper,
  detector?: Detector,
  progress?: (n: number) => void,
  engine?: Oversampler,
) {
  const oversample = opt.truePeak || opt.oversample;
  if (oversample) engine ??= portableOversampler();
  if (opt.truePeak) detector ??= scalarDetector();
  let verified = 0;
  const ceiling = 10 ** (opt.ceiling / 20);
  const onset = opt.soft ? ceiling * 10 ** (-opt.knee / 20) : ceiling;
  const width = ceiling - onset;
  const trace = peakTrace(planes, rate);
  let peakIn = 0,
    peakOut = 0,
    maxCut = 0;

  // Signed excess above the transfer curve. The quadratic knee joins
  // unity slope to a flat ceiling with continuous first derivative.
  function excess(x: number) {
    const a = Math.abs(x);
    if (a <= onset) return 0;
    const cut = a >= ceiling + width ? a - ceiling : (a - onset) ** 2 / (4 * width);
    return x < 0 ? -cut : cut;
  }

  for (const [channel, samples] of planes.entries()) {
    const values = channel === 0 ? trace.values : trace.right;
    const partial = (n: number) => progress?.((channel + n) / planes.length);

    function record(i: number, ratio: number) {
      const bin = Math.floor(i / trace.step);
      values[bin] = Math.max(values[bin], ratio);
    }

    if (!opt.truePeak) for (let i = 0; i < samples.length; i++) peakIn = Math.max(peakIn, Math.abs(samples[i]));
    if (oversample) {
      residual(samples, engine, excess, {
        clip: { onset, record, progress: (n) => partial(n * (opt.truePeak ? 0.15 : 1)) },
      });
    } else {
      for (let i = 0; i < samples.length; i++) {
        const v = samples[i];
        if (Math.abs(v) <= onset) continue;
        const cut = excess(v);
        samples[i] = v - cut;
        record(i, v / (v - cut));
      }
    }
    if (!opt.truePeak) {
      let reconstructed = 0;
      for (let i = 0; i < samples.length; i++) reconstructed = Math.max(reconstructed, Math.abs(samples[i]));
      const actual = oversample && reconstructed > ceiling ? smoothCeiling(samples, ceiling, rate) : reconstructed;
      peakOut = Math.max(peakOut, actual);
    }
    if (opt.truePeak)
      verified = Math.max(
        verified,
        constrain(samples, rate, ceiling, detector, values, trace.step, (n) => partial(0.15 + 0.85 * n)),
      );
    partial(1);
    for (let i = 0; i < values.length; i++) {
      if (values[i]) values[i] = db(values[i]);
      maxCut = Math.max(maxCut, values[i]);
    }
  }
  const note =
    maxCut > 0
      ? 'Sample peak ' +
        db(peakIn).toFixed(2) +
        ' → ' +
        db(peakOut).toFixed(2) +
        ' dBFS · Max cut ' +
        maxCut.toFixed(2) +
        ' dB'
      : 'No peaks clipped. Lower the ceiling to trim transients.';
  if (opt.truePeak) {
    const peak = db(verified);
    const change = maxCut > 0 ? 'Max cut ' + maxCut.toFixed(2) + ' dB' : 'No peaks clipped';
    return { trace, peak, note: 'Verified ' + (verified ? peak.toFixed(2) : '−∞') + ' dBTP · ' + change };
  }
  return { trace, note, peak: db(peakOut) };
}

// A sharp sample clamp after downsampling would alias all over again.
// Expand the required attenuation by the support of a short triangular
// kernel before smoothing. Every term in the average then covers the
// original over, so the smoothed envelope still guarantees the ceiling.
// A sliding maximum and two box filters use constant storage per track.
function smoothCeiling(x: Float32Array, ceiling: number, rate: number) {
  const w = Math.max(3, Math.round(rate * 0.00088));
  const radius = w - 1,
    size = 2 * w;
  const queue = new Int32Array(size);
  const first = new Float64Array(w),
    second = new Float64Array(w);
  let a = 0,
    b = 0,
    top = 0,
    head = 0,
    tail = 0,
    last = -Infinity;
  for (let j = 0; j < x.length + 2 * radius; j++) {
    const i = j - 2 * radius;
    if (head < tail && queue[head % size] < i) head++;
    if (j < x.length && Math.abs(x[j]) > ceiling) {
      while (head < tail && Math.abs(x[queue[(tail - 1) % size]]) <= Math.abs(x[j])) tail--;
      last = j;
      queue[tail++ % size] = j;
    }
    const e = head < tail ? 1 - ceiling / Math.abs(x[queue[head % size]]) : 0;
    const slot = j % w;
    a += e - first[slot];
    first[slot] = e;
    b += a - second[slot];
    second[slot] = a;
    // Reset roundoff once both box filters have fully drained. Do not
    // even rewrite clean samples beyond the support of a correction.
    if (i > last + 2 * radius) a = b = 0;
    if (i >= 0) {
      if (b > 0) x[i] = Math.max(-ceiling, Math.min(ceiling, x[i] * (1 - b / (w * w))));
      top = Math.max(top, Math.abs(x[i]));
    }
  }
  return top;
}
