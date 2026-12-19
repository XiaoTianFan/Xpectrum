import { interpolation4x } from '../metering/truePeak';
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

const { quarter, middle } = interpolation4x;
const taps = quarter.length,
  half = taps / 2;
const block = 8192;
const absSum = (h: Float64Array) => h.reduce((sum, v) => sum + Math.abs(v), 0);
const bound = Math.max(absSum(quarter), absSum(middle));
const db = (x: number) => 20 * Math.log10(x);

// Only filter the change made by clipping. The original signal passes
// untouched through quiet sections, with no latency or passband loss.
export function clip(
  planes: Float32Array[],
  rate: number,
  opt: Clipper,
  detector?: Detector,
  progress?: (n: number) => void,
) {
  const oversample = opt.truePeak || opt.oversample;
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

  const input = new Float32Array(block + 2 * taps);
  const change = new Float64Array(input.length);
  for (const [channel, samples] of planes.entries()) {
    const values = channel === 0 ? trace.values : trace.right;
    const partial = (n: number) => progress?.((channel + n) / planes.length);
    function record(i: number, ratio: number) {
      const bin = Math.floor(i / trace.step);
      values[bin] = Math.max(values[bin], ratio);
    }

    for (let start = 0; start < samples.length; start += block) {
      partial((start / samples.length) * (opt.truePeak ? 0.15 : 1));
      const count = Math.min(block, samples.length - start);
      // Keep the previous block's original tail, even after writing the
      // output in place. The two halos cover interpolation and decimation.
      if (start) input.copyWithin(0, block, block + taps);
      else input.fill(samples[0], 0, taps);
      const src = samples.subarray(start, start + count + taps);
      input.set(src, taps);
      input.fill(samples[samples.length - 1], taps + src.length, count + 2 * taps);
      let peak = 0;
      for (let i = taps; i < count + taps; i++) peak = Math.max(peak, Math.abs(input[i]));
      peakIn = Math.max(peakIn, peak);
      let possible = peak;
      if (oversample) {
        for (let i = 0; i < taps; i++)
          possible = Math.max(possible, Math.abs(input[i]), Math.abs(input[count + taps + i]));
        possible *= bound;
      }
      if (possible <= onset) {
        peakOut = Math.max(peakOut, peak);
        continue;
      }
      if (oversample) {
        change.fill(0, 0, count + 2 * taps);
        // Interpolate the 1/4, 1/2 and 3/4 phases together. Apply the
        // transpose of the interpolation kernels to downsample the excess.
        for (let k = 1; k < count + taps; k++) {
          let a = 0,
            b = 0,
            c = 0;
          for (let j = 0; j < half; j++) {
            const lo = input[k + j],
              hi = input[k + taps - 1 - j];
            a += lo * quarter[j] + hi * quarter[taps - 1 - j];
            b += (lo + hi) * middle[j];
            c += hi * quarter[j] + lo * quarter[taps - 1 - j];
          }
          const largest = Math.max(Math.abs(a), Math.abs(b), Math.abs(c));
          if (largest <= onset) continue;
          const at = k + half - 1 - taps;
          if (at >= 0 && at < count) record(start + at, largest / (largest - excess(largest)));
          const da = excess(a),
            db = excess(b),
            dc = excess(c);
          for (let j = 0; j < taps; j++) change[k + j] += da * quarter[j] + db * middle[j] + dc * quarter[taps - 1 - j];
        }
      }
      for (let i = 0; i < count; i++) {
        const x = input[taps + i],
          cut = excess(x);
        if (cut) record(start + i, x / (x - cut));
        const y = oversample ? x - (change[taps + i] + cut) * 0.25 : x - cut;
        // The reconstruction filter can overshoot. Enforce the requested
        // sample ceiling once more without any automatic normalization.
        samples[start + i] = Math.max(-ceiling, Math.min(ceiling, y));
        peakOut = Math.max(peakOut, Math.abs(samples[start + i]));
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
