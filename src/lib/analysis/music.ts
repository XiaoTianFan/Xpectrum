import { names } from './model';

// Krumhansl–Kessler major/minor key profiles rotated over pitch classes.
const profiles = [
  [6.35,2.23,3.48,2.33,4.38,4.09,2.52,5.19,2.39,3.66,2.29,2.88],
  [6.33,2.68,3.52,5.38,2.6,3.53,2.54,4.75,3.98,2.69,3.34,3.17],
];

export function keyOf(chroma: Float64Array) {
  const max = Math.max(...chroma);
  if (chroma.filter(x => x > max * .15).length < 3) return '—';
  const mean = chroma.reduce((a,b) => a+b, 0) / 12;
  let key = '—', best = .35;
  for (const [mode, profile] of profiles.entries()) {
    const avg = profile.reduce((a,b) => a+b, 0) / 12;
    for (let root = 0; root < 12; root++) {
      let xx = 0, yy = 0, xy = 0;
      for (let i = 0; i < 12; i++) {
        const x = chroma[(i + root) % 12] - mean, y = profile[i] - avg;
        xx += x*x;
        yy += y*y;
        xy += x*y;
      }
      const score = xy / Math.sqrt(xx * yy);
      if (score > best) {
        best = score;
        key = names[root] + (mode ? ' minor' : ' major');
      }
    }
  }
  return key;
}

// Adaptive peak picking on positive spectral flux, with a refractory interval.
export function attacks(flux: Float32Array, marks: Float32Array, dt: number, sensitivity: number) {
  const radius = Math.max(2, Math.round(.18 / dt));
  const result: number[] = [];
  let max = 0;
  for (const v of flux) max = Math.max(v, max);
  for (let i = 0; i < flux.length; i++) {
    const v = flux[i];
    if (v <= Math.max(.001, max * .035 / sensitivity) || v <= flux[i-1] || v < flux[i+1]) continue;
    let sum = 0, count = 0;
    for (let j = Math.max(0, i-radius); j <= Math.min(i+radius, flux.length-1); j++) {
      if (j !== i) { sum += flux[j]; count++; }
    }
    if (v < (sum / Math.max(1,count)) * (1 + .8/sensitivity)) continue;
    const prev = result.at(-1);
    if (prev !== undefined && (i - prev) * dt < .075) {
      if (v < flux[prev]) continue;
      marks[prev] = 0;
      result.pop();
    }
    marks[i] = 1;
    result.push(i);
  }
  return result.map(i => i * dt);
}

// Vote with nearby inter-onset intervals. Longer intervals support a
// candidate when they coincide with the second, third or fourth beat.
export function tempo(times: number[], dt: number) {
  if (times.length < 4 || dt > .12) return null;
  let best = .15, bpm = 0;
  for (let b = 48; b <= 210; b++) {
    const period = 60 / b;
    const tolerance = Math.max(dt, .035 * period);
    let score = 0;
    for (let i = 0; i < times.length - 1; i++) {
      for (let j = i + 1; j < Math.min(times.length, i + 10); j++) {
        const delta = times[j] - times[i];
        const beats = Math.round(delta / period);
        if (beats > 4) break;
        if (beats < 1) continue;
        const error = Math.abs(delta - beats * period) / tolerance;
        if (error < 3) score += Math.exp(-.5 * error * error) / (beats * (j-i));
      }
    }
    score /= times.length - 1;
    if (score > best) { best = score; bpm = b; }
  }
  return bpm || null;
}
