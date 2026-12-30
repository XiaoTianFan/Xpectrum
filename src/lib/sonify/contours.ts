import { clamp, pitchAt, type Field, type Settings, type Report } from './model';

// Parameter mapping alternative to resynthesizing an entire spectrum.
// Fourth-power centroids favor the bright edges without jumping abruptly
// between two adjacent peaks. Independent bands keep voices from swapping.
// Work is linear in the number of pixels plus samples × voices.
export function contours(map: Field, s: Settings, rate: number, out: Float32Array[], report: Report) {
  const { width: w, height: h, energy, pan } = map;
  const [left, right] = out;
  const step = (2 * Math.PI) / rate,
    count = s.bands,
    stereo = s.width / 100;
  // Integrate pixels faster than a 6 ms control rate rather than
  // undersampling a short render. Frame time is at the center of a cell.
  const frames = Math.min(w, Math.max(1, Math.floor(left.length / (0.006 * rate))));
  const points = new Float64Array(frames);
  const gainL = new Float64Array(frames),
    gainR = new Float64Array(frames);
  for (let voice = 0; voice < count; voice++) {
    const a = Math.round((voice * h) / count),
      b = Math.round(((voice + 1) * h) / count);
    let last = 0;
    for (let x = 0; x < frames; x++) {
      const x0 = Math.round((x * w) / frames),
        x1 = Math.round(((x + 1) * w) / frames);
      let total = 0,
        center = 0,
        position = 0;
      for (let i = x0; i < x1; i++) {
        for (let y = a; y < b; y++) {
          const index = i * h + y;
          const power = energy[index] ** 4;
          total += power;
          center += power * (y + 0.5);
          if (pan) position += power * pan[index];
        }
      }
      // Fade out on the current note and resume on the next. Empty
      // frames must not glide down to zero frequency.
      if (total > 0) {
        last = pitchAt(center / (total * h), s);
        const wide = pan ? clamp(position / total, -1, 1) : count === 1 ? 0 : (2 * voice) / (count - 1) - 1;
        const p = stereo * wide;
        const amp = (total / ((x1 - x0) * (b - a))) ** 0.25;
        gainL[x] = amp * (right ? Math.sqrt(1 - p) : 1);
        gainR[x] = amp * (right ? Math.sqrt(1 + p) : 0);
      } else gainL[x] = gainR[x] = 0;
      points[x] = last;
    }
    if (!last) {
      report((voice + 1) / count);
      continue;
    }
    for (let i = frames - 1; i >= 0; i--) {
      if (!points[i] || (!gainL[i] && !gainR[i] && i > 0 && !gainL[i - 1] && !gainR[i - 1])) points[i] = last;
      else last = points[i];
    }
    let phase = 0;
    for (let i = 0; i <= frames; i++) {
      const start = Math.max(0, Math.round(((i - 0.5) * left.length) / frames));
      const end = Math.min(left.length, Math.round(((i + 0.5) * left.length) / frames));
      const before = Math.max(0, i - 1),
        after = Math.min(i, frames - 1);
      const l = gainL[before],
        r = gainR[before],
        f = points[before];
      const dl = gainL[after] - l,
        dr = gainR[after] - r,
        df = points[after] - f;
      const scale = 1 / (end - start);
      for (let j = start; j < end; j++) {
        const t = (j - start) * scale,
          u = t * t * (3 - 2 * t);
        const sample = Math.sin(phase);
        left[j] += sample * (l + dl * u);
        if (right) right[j] += sample * (r + dr * u);
        phase += step * (f + df * u);
        if (phase > Math.PI) phase -= 2 * Math.PI;
      }
      if (!(i % 64)) report((voice + i / frames) / count);
    }
    report((voice + 1) / count);
  }
}
