export const scales = {
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
  harmonic: [0, 2, 3, 5, 7, 8, 11],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  mixolydian: [0, 2, 4, 5, 7, 9, 10],
  lydian: [0, 2, 4, 6, 7, 9, 11],
  phrygian: [0, 1, 3, 5, 7, 8, 10],
} as const;
export type Scale = keyof typeof scales;
export function randomSequence(seed: number) {
  // Mulberry32. The seed, not the number of times the user opens the
  // session, determines probabilistic hits and shuffled step order.
  return () => {
    let x = (seed = (seed + 0x6d2b79f5) | 0);
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

export function scalePitch(root: number, scale: Scale, degree: number) {
  return root + Math.floor(degree / 7) * 12 + scales[scale][((degree % 7) + 7) % 7];
}
export function nearestDegree(pitch: number, root: number, scale: Scale) {
  const octave = Math.floor((pitch - root) / 12);
  let best = 0,
    error = Infinity;
  for (let i = 0; i <= 7; i++) {
    const degree = octave * 7 + i;
    const e = Math.abs(scalePitch(root, scale, degree) - pitch);
    if (e < error) {
      best = degree;
      error = e;
    }
  }
  return best;
}
