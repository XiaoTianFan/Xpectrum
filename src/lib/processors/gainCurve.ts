function tangent(a: number, b: number) {
  return a * b > 0 ? (2 * a * b) / (a + b) : 0;
}

// A shape-preserving Hermite gain envelope. Finite differences evaluate
// each cubic using additions. Slopes are continuous through control points,
// and a gain ramp cannot overshoot either neighboring value.
export function gainSegment(v: Float64Array, j: number, step: number) {
  const begin = v[j],
    end = v[j + 1];
  const delta = end - begin;
  const l = j ? tangent(begin - v[j - 1], delta) : 0;
  const r = j + 2 < v.length ? tangent(delta, v[j + 2] - end) : 0;
  const square = (3 * delta - 2 * l - r) / (step * step);
  const cube = (l + r - 2 * delta) / (step * step * step);
  return { begin, first: l / step + square + cube, second: 2 * square + 6 * cube, third: 6 * cube };
}
