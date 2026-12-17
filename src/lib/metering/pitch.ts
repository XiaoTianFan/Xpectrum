import type { Settings } from './settings';

export type PitchReading = {
  // Most salient fundamental first. Keep Hz so the paused staff can be
  // respelled, retuned or switched to single-note mode without more samples.
  frequencies: number[];
  previous: number[][];
};

type Peak = { hz: number; amplitude: number; pan: number };
type Track = { hz: number; rank: number; age: number; missed: number; active: boolean };
const harmonicWeights = Float32Array.from({ length: 13 }, (_, i) => i ? 1 / Math.cbrt(i) : 0);
// A faint but present fundamental can sit far below its second harmonic.
harmonicWeights[2] = 0.94;
const MAX_VOICES = 6;

// A Hann-windowed sinusoid has a predictable three-bin main lobe. Its
// interpolated center is much more precise than the nearest FFT bin.
function peaks(power: Float32Array, step: number, left?: Float32Array) {
  const first = Math.max(2, Math.floor(25 / step));
  const last = Math.min(power.length - 2, Math.floor(11000 / step));
  let strongest = 0, total = 0;
  for (let i = first; i <= last; i++) {
    strongest = Math.max(strongest, power[i]);
    total += power[i];
  }
  // Reject silence, impulses and diffuse noise before trying any templates.
  if (strongest < 1e-8 || strongest * 36 < total) return [];
  const found: Peak[] = [];
  const floor = Math.max(strongest * 0.0004, 1e-9);
  for (let i = first; i <= last; i++) {
    const value = power[i];
    if (value < floor || value < power[i - 1] || value <= power[i + 1]) continue;
    const a = Math.sqrt(power[i - 1]), b = Math.sqrt(value), c = Math.sqrt(power[i + 1]);
    const delta = 2 * (c - a) / (2 * b + a + c);
    const hz = (i + delta) * step;
    if (hz < 25) continue;
    found.push({ hz, amplitude: b * (1 + 0.69 * delta * delta), pan: left ? left[i] / value : 0.5 });
  }
  found.sort((a, b) => b.amplitude - a.amplitude);
  return found.slice(0, 48);
}

function harmonic(hz: number, base: number, step: number, spread = 0.014) {
  const n = Math.round(hz / base);
  return n > 0 && Math.abs(hz - n * base) < Math.max(step * 0.65, hz * spread) ? n : 0;
}

// An upper fifth can land on the bass's third harmonic (e.g. G2 and D4).
// Keep that peak for the next pass only if it's prominent, stronger than the
// second harmonic, and there's another independent voice in between. A note
// near half its frequency can already account for the peak as its octave.
function upperFifth(peaks: Peak[], bass: number, peak: Peak, loudest: number, step: number) {
  if (peak.amplitude < loudest * 0.35) return false;
  let between = false;
  for (const q of peaks) {
    const ratio = q.hz / bass;
    if (ratio < 0.95 && q.amplitude >= loudest * 0.15) return false;
    if (Math.abs(ratio - 1.5) < 0.13 && q.amplitude > peak.amplitude * 0.2) return false;
    if (Math.abs(ratio - 2) < 0.04 && q.amplitude > peak.amplitude * 0.8) return false;
    if (q.amplitude >= loudest * 0.2 && ratio < 2.85 && !harmonic(q.hz, bass, step, 0.043)) between = true;
  }
  return between;
}

// Fit one harmonic family at a time, then look for independently supported
// voices in the residual. A strong overtone alone is not another voice.
export function fundamentals(power: Float32Array, step: number, left?: Float32Array) {
  const all = peaks(power, step, left);
  if (!all.length) return [];
  const loudest = all[0].amplitude;
  let remaining = all;
  const voices: number[] = [];
  while (remaining.length && voices.length < MAX_VOICES) {
    let best = 0, base = 0, pan = 0;
    for (const peak of remaining) {
      if (peak.amplitude < loudest * 0.035) break;
      // A missing fundamental needs a second, third and at least one more
      // partial. Don't infer a subharmonic under a chord with other strong
      // tones, or mistake two notes a fifth apart for one missing bass.
      for (let divisor = 1; divisor <= (voices.length ? 1 : 2); divisor++) {
        const hz = peak.hz / divisor;
        if (hz < 25 || hz > 4500) continue;
        let score = 0, count = 0, third = false, other = 0;
        for (const p of remaining) {
          // Distinct stereo positions can disambiguate even exact octaves.
          const n = Math.abs(p.pan - peak.pan) < 0.85 ? harmonic(p.hz, hz, step) : 0;
          if (divisor === 2 && (!n || Math.abs(p.hz / hz - n) > 0.003 * n)) {
            other = Math.max(other, p.amplitude);
          }
          if (!n || n > 12) continue;
          count++;
          if (n === 3) third = true;
          score += p.amplitude * harmonicWeights[n];
        }
        if (divisor === 2) {
          if (count < 3 || !third || other > 0.11 * loudest) continue;
          score *= 1.2;
        }
        if (score > best) {
          best = score;
          base = hz;
          pan = peak.pan;
        }
      }
    }
    if (!base || best < loudest * 0.18) break;
    let weight = 0, sum = 0;
    remaining = remaining.filter(p => {
      const separation = Math.abs(p.pan - pan);
      if (separation >= 0.85) return true;
      // Clear a slightly wider neighborhood than the fit to reject leakage,
      // vibrato and detuned copies of the same partial.
      const n = harmonic(p.hz, base, step, 0.043);
      if (!n) return true;
      if (n === 3 && upperFifth(all, base, p, loudest, step)) return true;
      if (n <= 8 && harmonic(p.hz, base, step)) {
        sum += p.amplitude * p.hz / n;
        weight += p.amplitude;
      }
      return false;
    });
    voices.push(sum / weight);
  }
  return voices;
}

export function noteNumber(hz: number, tuning: number) {
  return 69 + 12 * Math.log2(hz / tuning);
}

// Stabilize voices individually. An intermittent overtone must not freeze a
// held chord or prevent a new melody note from appearing alongside it.
export class PitchTracker {
  private tracks: Track[] = [];
  private current: number[] = [];
  private previous: number[][] = [];
  private transition = '';
  private changing = 0;
  private held = 0;

  constructor(private step: number) {}

  push(power: Float32Array, seconds: number, options: Settings['pitch'], left?: Float32Array): PitchReading {
    const { response, tuning } = options;
    const ms = seconds * 1000;
    const blend = response ? 1 - Math.exp(-ms / response) : 1;
    const raw = fundamentals(power, this.step, left);
    for (const track of this.tracks) track.missed += ms;
    for (const [rank, hz] of raw.entries()) {
      // Match within just over half a semitone so a new key gets a new
      // attack, but small tuning changes don't interrupt a held voice.
      let track = this.tracks.find(t => Math.abs(hz / t.hz - 1) < 0.033);
      if (track?.missed === 0) continue;
      if (!track) {
        track = { hz, rank, age: 0, missed: 0, active: false };
        this.tracks.push(track);
      }
      track.hz += (hz - track.hz) * blend;
      track.rank += (rank - track.rank) * blend;
      track.age += ms;
      track.missed = 0;
      if (track.age >= response) track.active = true;
    }
    this.tracks = this.tracks.filter(t => !t.missed || (t.active && t.missed < response));
    const active = this.tracks.filter(t => t.active).sort((a, b) => a.rank - b.rank);
    const byNote = new Map<number, number>();
    for (const { hz } of active) {
      const key = Math.round(noteNumber(hz, tuning));
      if (!byNote.has(key)) byNote.set(key, hz);
      if (byNote.size === MAX_VOICES) break;
    }
    // Interpret both frames at the current reference. Retuning the meter
    // while a note is held should not add another note to the staff.
    const key = (notes: number[]) => notes.sort((a, b) => a - b).join(',');
    const signature = key([...byNote.keys()]);
    if (signature !== key(this.current.map(hz => Math.round(noteNumber(hz, tuning))))) {
      // While one chord replaces another the FFT briefly contains both.
      // Skip a one-frame union, but never freeze on a busy passage.
      if (response && this.current.length && signature && this.transition !== signature && this.changing < 80) {
        this.changing += ms;
        this.transition = signature;
        return { frequencies: this.current, previous: this.previous };
      }
      if (this.held >= 100 && this.current.length) this.previous = [...this.previous.slice(-5), this.current];
      this.held = 0;
    }
    this.changing = 0;
    this.transition = '';
    this.held += ms;
    this.current = [...byNote.values()];
    return { frequencies: this.current, previous: this.previous };
  }
}
