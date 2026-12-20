import { clippingPeaks, portableOversampler, residual, type Oversampler } from './oversample';
import { smoothCeiling, constrain, scalarDetector, type Detector } from './trueCeiling';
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

    // Store one bit per oversampled event on the source grid. Coupling
    // the correction to display bins could change audio with track offset.
    const active = oversample && !opt.truePeak ? new Uint32Array(Math.ceil(samples.length / 32)) : null;
    let clipped = false;
    function record(i: number, ratio: number) {
      if (active) active[i >>> 5] |= 1 << (i & 31);
      clipped = true;
      const bin = Math.floor(i / trace.step);
      values[bin] = Math.max(values[bin], ratio);
    }

    if (!opt.truePeak) for (let i = 0; i < samples.length; i++) peakIn = Math.max(peakIn, Math.abs(samples[i]));
    if (oversample) {
      residual(samples, engine, excess, {
        clip: { onset, ceiling, record, progress: (n) => partial(n * (opt.truePeak ? 0.15 : 1)) },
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
      if (active && clipped) {
        const peakAt = clippingPeaks(samples, engine, ceiling, active);
        peakOut = Math.max(peakOut, smoothCeiling(samples, ceiling, rate, peakAt, values, trace.step));
      } else {
        for (let i = 0; i < samples.length; i++) peakOut = Math.max(peakOut, Math.abs(samples[i]));
      }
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
