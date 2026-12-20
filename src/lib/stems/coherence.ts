// Estimates share a stereo subspace when the recording itself has only
// one independent channel. This can change inside a section, e.g. a mono
// interview cut into a stereo recording. Never create a new side signal
// or fill a silent channel there, even if the network has non-zero biases.
type Projection = [number, number, number];
const full: Projection = [1, 0, 1];
const silent: Projection = [0, 0, 0];

// Sum *blocks*, avoiding both four passes over each input sample and
// subtraction of large running sums when the recording falls silent.
function moments([left, right]: Float32Array[], step: number, count: number) {
  const sums = new Float64Array(count * 3);
  for (let k = 0; k < count; k++) {
    const end = Math.min((k + 1) * step, left.length);
    let l = 0,
      r = 0,
      cross = 0;
    if (!right) {
      for (let i = k * step; i < end; i++)
        if (left[i] !== 0) {
          // A mono recording only needs the silence check.
          l = r = 1;
          break;
        }
    } else {
      for (let i = k * step; i < end; i++) {
        l += left[i] * left[i];
        r += right[i] * right[i];
        cross += left[i] * right[i];
      }
    }
    sums[k * 3] = l;
    sums[k * 3 + 1] = cross;
    sums[k * 3 + 2] = r;
  }
  return sums;
}

function projection(sums: Float64Array, k: number): Projection {
  let l = 0,
    r = 0,
    cross = 0;
  const end = Math.min(sums.length, (k + 2) * 3);
  for (let j = Math.max(0, (k - 2) * 3); j < end; j += 3) {
    l += sums[j];
    cross += sums[j + 1];
    r += sums[j + 2];
  }
  const power = l + r;
  if (!power) return silent;
  const gap = Math.hypot(l - r, 2 * cross);
  // Ratio of the minor and major eigenvalues of the local covariance.
  // Only correct a measurable collapse of the second dimension. Taper
  // from full correction at -80 dB to untouched audio at -50 dB.
  const ratio = (power - gap) / (power + gap);
  if (ratio >= 1e-5) return full;
  const weight = ratio <= 1e-8 ? 1 : (-Math.log10(ratio) - 5) / 3;
  const balance = (l - r) / gap;
  return [1 - 0.5 * weight * (1 - balance), (weight * cross) / gap, 1 - 0.5 * weight * (1 + balance)];
}

export function preserveImage(input: Float32Array[], estimates: Float32Array[], rate: number) {
  const length = input[0].length;
  const step = Math.max(1, Math.round(rate * 0.004));
  const count = Math.ceil(length / step);
  const sums = moments(input, step, count);
  let a = projection(sums, 0);
  for (let k = 0; k < count; k++) {
    const start = k * step;
    const end = Math.min(length, start + step);
    const b = projection(sums, k + 1);
    if (a === full && b === full) continue;
    if (a === silent && b === silent) {
      for (const y of estimates) y.fill(0, start, end);
      continue;
    }
    for (let i = start; i < end; i++) {
      const t = (i - start) / (end - start);
      const w = t * t * (3 - 2 * t);
      const l = a[0] + w * (b[0] - a[0]);
      const c = a[1] + w * (b[1] - a[1]);
      const r = a[2] + w * (b[2] - a[2]);
      if (input.length === 1) {
        for (const y of estimates) y[i] *= l;
      } else {
        for (let j = 0; j < estimates.length; j += 2) {
          const x = estimates[j][i],
            y = estimates[j + 1][i];
          estimates[j][i] = l * x + c * y;
          estimates[j + 1][i] = c * x + r * y;
        }
      }
    }
    a = b;
  }
  return estimates;
}
