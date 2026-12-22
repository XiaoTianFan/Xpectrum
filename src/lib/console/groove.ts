// Quantized eight-voice rhythm model. See dsp/pattern/train_groove.py.
// The network is unpacked only when the user generates percussion.
import { GROOVE_WEIGHTS } from './grooveWeights';
import type { MidiNote } from './instrument';
import type { Melody } from './midiDevices';
import { clamp } from './model';
import { randomSequence } from './tonality';
import { drumStyles, drumPitches, type DrumHit } from './sparksTypes';

const lags = [1, 2, 4, 8, 16];
function unpack() {
  const data = Uint8Array.from(atob(GROOVE_WEIGHTS), (c) => c.charCodeAt(0));
  const view = new DataView(data.buffer);
  let pos = 0;
  function vector(n: number) {
    const v = new Float32Array(n);
    for (let i = 0; i < n; i++, pos += 4) v[i] = view.getFloat32(pos, true);
    return v;
  }
  function layer(n: number, m: number) {
    const scale = vector(m),
      w = new Float32Array(m * n);
    for (let r = 0; r < m; r++) for (let j = 0; j < n; j++) w[r * n + j] = view.getInt8(pos++) * scale[r];
    const bias = vector(m);
    return (x: Float32Array, y: Float32Array, final = false) => {
      let k = 0;
      for (let r = 0; r < m; r++) {
        let sum = bias[r];
        for (let j = 0; j < n; j++) sum += w[k++] * x[j];
        y[r] = final ? sum : Math.tanh(sum);
      }
    };
  }
  const net = [layer(67, 48), layer(48, 32), layer(32, 24)];
  if (pos !== data.length) throw new Error('Invalid percussion model.');
  return net;
}
let model: ReturnType<typeof unpack>;
function primer(m: Melody, notes: readonly MidiNote[], bpm: number) {
  const lead = new Uint8Array(16 * 8);
  if (!notes.length || m.prompt === 'fresh') return lead;
  let end = 0;
  for (const n of notes) end = Math.max(end, n.start + n.duration);
  const rate = (bpm * m.division) / 60;
  const start = Math.ceil((end * rate) / 16 - 1e-6) * 16 - 16;
  for (const n of notes) {
    const step = Math.round(n.start * rate) - start;
    if (step < 0 || step > 15) continue;
    const i = drumPitches.indexOf(n.pitch);
    // A pitched prompt gives the model a kick/snare rhythmic skeleton.
    lead[step * 8 + (i < 0 ? (step % 8 === 4 ? 1 : 0) : i)] = 1;
  }
  return lead;
}
export function generateGroove(m: Melody, bpm: number, prompt: readonly MidiNote[] = []) {
  const [one, two, out] = (model ??= unpack());
  const rng = randomSequence(m.seed),
    count = m.tokens.length;
  const groove: DrumHit[][] = [];
  const history = new Uint8Array((16 + count) * 8);
  history.set(primer(m, prompt, bpm));
  const x = new Float32Array(67),
    a = new Float32Array(48),
    b = new Float32Array(32),
    y = new Float32Array(24);
  x[Object.keys(drumStyles).indexOf(m.drumStyle ?? 'rock')] = 1;
  x[21 + m.density] = 1;
  const fill = (m.fill ?? 30) * 0.01,
    anchor = (m.anchor ?? 65) * 0.01;
  const pocket = ((m.syncopation ?? 50) - 50) * 0.02;
  const inverse = 100 / m.temperature;
  for (let i = 0; i < count; i++) {
    x.fill(0, 5, 21);
    x[5 + (i % 16)] = 1;
    const close = i >= count - Math.round(8 * fill);
    x[26] = close ? Math.min(1, fill * 1.4) : 0;
    for (let j = 0; j < lags.length; j++) {
      let prev = (16 + i - lags[j]) * 8;
      for (let k = 0; k < 8; k++) x[27 + j * 8 + k] = history[prev++];
    }
    one(x, a);
    two(a, b);
    out(b, y, true);
    const hits: DrumHit[] = [];
    // A learned joint context drives this step. Pick a physically playable
    // subset of its candidate hits, with one hat articulation per foot.
    for (let voice = 0; voice < 8; voice++) {
      const kick = voice === 0 && i % 8 === 0,
        back = voice === 1 && i % 8 === 4;
      const guide = (kick || back) && (!close || i % 4 === 0);
      const accent = i % 4 === 0 ? -0.35 : i % 2 ? 1 : 0.4;
      let logit = y[voice] + (m.density - 2) * 0.22 + pocket * accent;
      if (close && voice >= 6) logit += fill * 1.3;
      // Temper uncertainty without multiplying the false-positive rate
      // on all eight sparse voices at high temperatures.
      let probability = 1 / (1 + Math.exp(-logit * inverse + 0.95 * (1 - inverse)));
      if (guide) probability += anchor * (1 - probability);
      const pick = rng(),
        vNoise = rng() - 0.5,
        drift = rng() - 0.5;
      if (pick > probability && !(kick && i === 0)) continue;
      const velocity = clamp(Math.round((y[8 + voice] + vNoise * 0.16) * 127), 26, 124);
      hits.push({
        voice,
        velocity: guide ? Math.max(88, velocity) : velocity,
        delay: Math.round(clamp(y[16 + voice] + drift * 0.075, -0.32, 0.32) * 1000) / 1000,
      });
    }
    let hat = false,
      hands = 0;
    const selected = hits
      .sort((a, b) => b.velocity - a.velocity)
      .filter((h) => {
        if (h.voice === 0) return true;
        if (h.voice === 2 || h.voice === 3) {
          if (hat) return false;
          hat = true;
        }
        return ++hands <= 2;
      });
    for (const h of selected) history[(16 + i) * 8 + h.voice] = 1;
    groove.push(selected);
  }
  return groove;
}
