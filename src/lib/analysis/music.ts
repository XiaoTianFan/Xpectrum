import { names, tempoRanges, type Options } from './model';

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

// Each inter-onset interval can support up to four beats. Cache the
// votes by integer frame lag, then slide the window by removing outgoing
// pairs and adding incoming ones. No per-frame search over the whole file.
export function rhythm(times: number[], dt: number, duration: number,
  options: Pick<Options, 'tempoRange' | 'tempoWindow'>,
  bpm: Float32Array, density: Float32Array, pulse: Float32Array) {
  const [min, max] = tempoRanges[options.tempoRange];
  const scores = new Float64Array(max+1);
  const global = new Float64Array(max+1);
  const cache = new Map<number, Float32Array>();
  const intervals = (i: number, j: number, direction: 1 | -1, target = scores) => {
    const lag = Math.round((times[j] - times[i])/dt);
    if (lag*dt > 4.5 * 60/min || dt > .12) return;
    let votes = cache.get(lag);
    if (!votes) {
      votes = new Float32Array(max+1);
      for (let b: number = min; b <= max; b++) {
        const period = 60/b;
        const beats = Math.round(lag*dt/period);
        if (beats < 1 || beats > 4) continue;
        const error = Math.abs(lag*dt - beats*period) / Math.max(dt, .035*period);
        if (error < 3) votes[b] = Math.exp(-.5*error*error)/beats;
      }
      cache.set(lag, votes);
    }
    for (let b: number = min; b <= max; b++) {
      const weight = votes[b] / (j-i);
      target[b] += direction * weight;
    }
  };
  function best(values: Float64Array, count: number) {
    if (count < 4 || dt > .12) return 0;
    let peak = .3 * (count-1), winner = 0;
    for (let b: number = min; b <= max; b++) {
      if (values[b] > peak) { peak = values[b]; winner = b; }
    }
    return winner;
  }
  // Include every pair in the track estimate once, even when a short
  // local window never contains both events.
  for (let i = 0; i < times.length; i++)
    for (let j = i+1; j < Math.min(i+10,times.length); j++) intervals(i,j,1,global);
  const overall = best(global, times.length);
  const radius = options.tempoWindow / 2;
  const stride = Math.max(1, Math.round(.25/dt));
  let left = 0, right = 0, nearest = 0;
  for (let f = 0; f < bpm.length; f += stride) {
    const t = (f + .5 * Math.min(stride-1,bpm.length-1-f)) * dt;
    const start = Math.max(0,t-radius), end = Math.min(duration,t+radius);
    while (left < right && times[left] < start) {
      for (let j = left+1; j < Math.min(left+10,right); j++) intervals(left,j,-1);
      left++;
    }
    while (right < times.length && times[right] < end) {
      for (let j = Math.max(left,right-9); j < right; j++) intervals(j,right,1);
      right++;
    }
    const count = right - left;
    density.fill(count / Math.max(dt, end-start), f, f+stride);
    const local = best(scores,count);
    if (!local) continue;
    while (nearest+1 < times.length && Math.abs(times[nearest+1]-t) <= Math.abs(times[nearest]-t)) nearest++;
    // Do not paint a tempo through silent passages.
    if (Math.abs(times[nearest]-t) > 90/local) continue;
    bpm.fill(local, f, f+stride);
    const full = (count-1) + (count-2)/4 + (count-3)/9 + Math.max(0,count-4)/16;
    pulse.fill(Math.min(100, 100*scores[local]/full), f, f+stride);
  }
  return overall || null;
}
