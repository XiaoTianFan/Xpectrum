import { available, blocks, type Advance } from './flow';
import { portableConvolution, type Convolution } from '../processors/convolution';
import { ears } from './ears';
import { stops } from './headphones';
import type { Cabinet, EarModel } from './hardware';
import { clamp, convolutionFlow, interpolate, minimumPhase, ratio, type Response } from './response';

// Use only measured interaural differences. This keeps the playback
// system's transfer separate from the mannequin's common ear response.
// Coherent bass sums in amplitude. Highs approach equal-power summation.
export function earGains(stage: EarModel) {
  const { us, shadow } = ears[stage.angle];
  const far = interpolate(stops, shadow);
  const m = stage.binaural;
  const gain =
    (opposite: boolean): Response =>
    (f) => {
      const q = ratio(far(f));
      const direct = 1 / Math.sqrt(1 + q * q + (2 * q) / (1 + (f / 440) ** 2));
      return 20 * Math.log10(opposite ? Math.max(1e-9, m * direct * q) : 1 - m + m * direct);
    };
  return { near: gain(false), far: gain(true), delay: us * 1e-6 };
}

// A Thiran allpass supplies the fractional part of the measured time
// difference without a magnitude change. At narrow angles or 8 kHz it
// can be shorter than one sample. A centered interpolator would truncate
// the start of the far-ear response in those cases.
function offset(ir: Float64Array, delay: number) {
  const order = Math.max(1, Math.min(6, Math.round(delay)));
  const lag = Math.max(0, Math.round(delay) - order);
  const d = delay - lag;
  const a = [1];
  for (let k = 1; k <= order; k++) a[k] = (((-a[k - 1] * (order - k + 1)) / k) * (d - order + k - 1)) / (d + k);
  const out = new Float64Array(ir.length);
  for (let j = 0; j < ir.length / 4 - lag; j++) {
    let y = a[order] * ir[j];
    for (let k = 1; k <= Math.min(j, order); k++) {
      y += a[order - k] * ir[j - k] - a[k] * out[lag + j - k];
    }
    out[lag + j] = y;
  }
  return out;
}

export function toneStage(x: Float32Array[], rate: number, tone: Response, engine: Convolution, stage?: EarModel) {
  toneFlow(x, rate, tone, engine, available, stage)(x[0].length);
}
export function toneFlow(
  x: Float32Array[],
  rate: number,
  tone: Response,
  engine: Convolution,
  input: Advance,
  stage?: EarModel,
): Advance {
  const [l, r] = x;
  if (!r || !stage?.binaural || !stage.width) {
    return convolutionFlow(x, minimumPhase(rate, tone), engine, input);
  }
  // Mirror a pair of speakers. The mid and side eigenvectors turn the
  // 2x2 matrix into two independent FIRs (near + far and near - far).
  const ears = earGains(stage);
  const direct = minimumPhase(rate, (f) => tone(f) + ears.near(f));
  const cross = offset(
    minimumPhase(rate, (f) => tone(f) + ears.far(f)),
    ears.delay * rate,
  );
  for (let j = 0; j < direct.length / 4; j++) {
    const d = direct[j],
      c = cross[j];
    direct[j] = d + c;
    cross[j] = d - c;
  }
  const split = blocks(l.length, 1.5 * direct.length, input, (from, end) => {
    for (let i = from; i < end; i++) {
      const a = l[i],
        b = r[i];
      l[i] = 0.5 * (a + b);
      r[i] = 0.5 * (a - b);
    }
  });
  const mid = convolutionFlow([l], direct, engine, split);
  const side = convolutionFlow([r], cross, engine.independent?.() ?? portableConvolution, split);
  // Both convolution plans pull the same blocks from the split. Pack
  // two consecutive mono blocks into the real and imaginary lanes.
  return blocks(
    l.length,
    1.5 * direct.length,
    (through) => {
      mid(through);
      side(through);
    },
    (from, end) => {
      for (let i = from; i < end; i++) {
        const m = l[i],
          s = r[i];
        l[i] = m + s;
        r[i] = m - s;
      }
    },
  );
}

function nextPrime(n: number) {
  outer: for (let v = n | 1; ; v += 2) {
    for (let i = 3; i * i <= v; i += 2) if (v % i === 0) continue outer;
    return v;
  }
}

// Image taps precede an eight-line orthogonal feedback delay network.
// Prime lengths disperse modes. Calibrate feedback at the mid-band
// reference, including the one-pole absorption on every traversal.
export function roomField(x: Float32Array[], rate: number, model: Cabinet, progress: (n: number) => void) {
  roomFlow(x, rate, model, available, progress)(x[0].length);
}
export function roomFlow(
  x: Float32Array[],
  rate: number,
  model: Cabinet,
  input: Advance,
  progress?: (n: number) => void,
): Advance {
  if (!model?.level) return input;
  const [l, r] = x;
  const pre = (model.preDelay * rate) / 1000;
  const wall = [1, 1.584, 2.316, 3.543, 4.259].map((t) => Math.max(1, Math.round(t * pre)));
  const ring = 2 ** Math.ceil(Math.log2(wall.at(-1) + 1));
  const mask = ring - 1;
  const a = new Float32Array(ring),
    b = new Float32Array(ring);
  const spread = rate * clamp(model.decay * 0.058, 0.005, 0.039);
  const line = [0.71, 0.819, 0.927, 1.033, 1.15, 1.283, 1.415, 1.614].map(
    (f) => new Float32Array(nextPrime(Math.round(f * spread))),
  );
  const idx = new Int32Array(8),
    v = new Float64Array(8);
  const cutoff = 1 - Math.exp((-2 * Math.PI * model.damping) / rate);
  // Mean energy loss for the 500 Hz and 1 kHz octave centers.
  const loss = Math.sqrt(
    1 +
      (2 * (1 - cutoff) * (Math.sin((Math.PI * 500) / rate) ** 2 + Math.sin((Math.PI * 1000) / rate) ** 2)) /
        (cutoff * cutoff),
  );
  const gain = line.map((d) => Math.min(0.985, loss * 10 ** ((-3 * d.length) / (model.decay * rate))));
  const late = 0.54 * Math.sqrt(1 - gain.reduce((acc, h) => acc + h * h, 0) / 8);
  const excitation = [1, -1, 1, -1, -1, 1, 1, -1];
  const side = [1, 1, -1, -1, 1, -1, 1, -1];
  const tap = (x: Float32Array, y: Float32Array, i: number, shift: number) =>
    0.49 * y[(i - wall[0] - shift) & mask] +
    0.34 * x[(i - wall[1] + shift) & mask] -
    0.26 * y[(i - wall[2]) & mask] +
    0.23 * x[(i - wall[3] - shift) & mask] -
    0.18 * y[(i - wall[4]) & mask];
  const delta = Math.round(Math.min(rate * 0.0006, 0.2 * pre));
  return blocks(l.length, 1, input, (from, end) => {
    for (let i = from; i < end; i++) {
      if (progress && !(i & 65535)) progress(i / l.length);
      a[i & mask] = l[i];
      b[i & mask] = r ? r[i] : l[i];
      let total = 0;
      for (let k = 0; k < 8; k++) {
        v[k] += cutoff * (line[k][idx[k]] - v[k]);
        total += v[k];
      }
      const mid = 0.25 * (a[(i - wall[1]) & mask] + b[(i - wall[1]) & mask]);
      const dif = 0.25 * (a[(i - wall[1]) & mask] - b[(i - wall[1]) & mask]);
      for (let k = 0; k < 8; k++) {
        // (I - 2 uu' / 8) with u = (1, ..., 1) is energy preserving.
        line[k][idx[k]] = mid * excitation[k] + dif * side[k] + gain[k] * (v[k] - 0.25 * total);
        if (++idx[k] === line[k].length) idx[k] = 0;
      }
      const even = v[0] - v[2] + v[4] - v[6],
        odd = v[1] + v[3] - v[5] - v[7];
      const left = tap(a, b, i, 0) + late * (even + odd);
      const right = tap(b, a, i, delta) + late * (even - odd);
      l[i] += model.level * (r ? left : 0.5 * (left + right));
      if (r) r[i] += model.level * right;
    }
  });
}
