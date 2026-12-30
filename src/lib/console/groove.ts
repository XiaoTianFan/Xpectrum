import { type Pulse, beatAt } from './tempo';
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
  const one = layer(67, 48),
    two = layer(48, 32),
    out = layer(32, 24);
  // A groove step depends only on style, density, position in the
  // sixteenth grid, five 8-voice hit masks, and the closing fill. Store
  // a bounded set of exact network outputs, never any random decisions.
  // Packing the discrete inputs takes 50 bits, exact in a JS number.
  const slots = 4096;
  const keys = new Float64Array(slots).fill(-1);
  const fills = new Float32Array(slots);
  const outputs = new Float32Array(slots * 24);
  function net(code: number, x: Float32Array, a: Float32Array, b: Float32Array, y: Float32Array) {
    // Direct mapped. Verify the entire key on lookup. Collisions only
    // evict old rows and never change which settings reach the model.
    const slot = (Math.imul(code, 0x9e3779b1) ^ Math.imul(code / 4294967296, 0x85ebca6b)) >>> 20;
    const at = slot * 24;
    if (code === keys[slot] && x[26] === fills[slot]) {
      for (let i = 0; i < 24; i++) y[i] = outputs[at + i];
      return;
    }
    one(x, a);
    two(a, b);
    out(b, y, true);
    keys[slot] = code;
    fills[slot] = x[26];
    outputs.set(y, at);
  }
  if (pos !== data.length) throw new Error('Invalid percussion model.');
  return net;
}
let model: ReturnType<typeof unpack>;
export function groovePrimer(m: Melody, notes: readonly MidiNote[], bpm: Pulse, beats: number) {
  const bar = beats * 4,
    lookback = Math.max(16, bar);
  const lead = new Uint8Array(lookback * 8);
  if (!notes.length || m.prompt === 'fresh') return lead;
  let end = 0;
  for (const n of notes) end = Math.max(end, n.start + n.duration);
  const rate = 4;
  const start = Math.ceil((beatAt(bpm, end) * rate) / bar - 1e-6) * bar - lookback;
  for (const n of notes) {
    const step = Math.round(beatAt(bpm, n.start) * rate) - start;
    if (step < 0 || step >= lookback) continue;
    const i = drumPitches.indexOf(n.pitch);
    // A pitched prompt gives the model a kick/snare rhythmic skeleton.
    lead[step * 8 + (i < 0 ? (step % 8 === 4 ? 1 : 0) : i)] = 1;
  }
  return lead;
}
export function generateGroove(
  m: Melody,
  bpm: Pulse,
  prompt: readonly MidiNote[] = [],
  beats = 4,
  prepared?: Uint8Array,
) {
  const network = (model ??= unpack());
  const rng = randomSequence(m.seed),
    count = Math.ceil((m.tokens.length * 4) / m.division);
  // The training grid is always sixteenths. Hold the beat phase steady
  // across rate changes and start the accents afresh at each bar line.
  const bar = 4 * beats,
    lookback = Math.max(16, bar);
  const groove: DrumHit[][] = [];
  const history = new Uint8Array((lookback + count) * 8);
  history.set(prepared ?? groovePrimer(m, prompt, bpm, beats));
  const x = new Float32Array(67),
    a = new Float32Array(48),
    b = new Float32Array(32),
    y = new Float32Array(24);
  const style = Object.keys(drumStyles).indexOf(m.drumStyle ?? 'rock');
  const group = (style * 5 + m.density) * 16;
  x[style] = 1;
  x[21 + m.density] = 1;
  const fill = (m.fill ?? 30) * 0.01,
    anchor = (m.anchor ?? 65) * 0.01;
  const pocket = ((m.syncopation ?? 50) - 50) * 0.02;
  const inverse = 100 / m.temperature;
  let snares = 0,
    cymbals = 0;
  const ghost = m.ghosts ?? 'natural';
  const hat = m.drumStyle === 'jazz' || m.drumStyle === 'latin' ? 4 : 2;
  for (let i = 0; i < count; i++) {
    const beat = i % bar;
    if (i >= 16) {
      const old = (lookback + i - 16) * 8;
      snares -= history[old + 1];
      cymbals -= history[old + 2] + history[old + 3] + history[old + 4];
    }
    x.fill(0, 5, 21);
    x[5 + (beat % 16)] = 1;
    const close = i >= count - Math.round(8 * fill);
    x[26] = close ? Math.min(1, fill * 1.4) : 0;
    let code = group + (beat % 16);
    for (let j = 0; j < lags.length; j++) {
      let prev = (lookback + i - (j === lags.length - 1 ? bar : lags[j])) * 8;
      let mask = 0;
      for (let k = 0; k < 8; k++) {
        const hit = history[prev++];
        mask |= hit << k;
        x[27 + j * 8 + k] = hit;
      }
      code = code * 256 + mask;
    }
    network(code, x, a, b, y);
    const hits: DrumHit[] = [];
    // A learned joint context drives this step. Pick a physically playable
    // subset of its candidate hits, with one hat articulation per foot.
    for (let voice = 0; voice < 8; voice++) {
      const kick = voice === 0 && beat % 8 === 0,
        back = voice === 1 && beat % 8 === 4;
      const guide = (kick || back) && (!close || i % 4 === 0);
      const accent = i % 4 === 0 ? -0.35 : i % 2 ? 1 : 0.4;
      let logit = y[voice] + (m.density - 2) * 0.22 + pocket * accent;
      if (close && voice >= 6) logit += fill * 1.3;
      const secondary = voice === 1 && !back && !close;
      if (!close && !kick && voice === 0) logit -= 0.13;
      // A chance snare roll feeding its own history can otherwise take
      // over the next bar. Preserve the backbeat and intentional fills.
      if (secondary) {
        const excess = snares - (1.8 + m.density + (hat === 4 ? 2 : 0));
        if (excess > 0) logit -= Math.min(3, excess * 0.42);
      }
      if (!close && voice === hat && i % 2 === 0) {
        const missing = 3 + m.density * 1.5 - cymbals;
        if (missing > 0) logit += Math.min(0.92, missing * 0.15);
      }
      // Temper uncertainty without multiplying the false-positive rate
      // on all eight sparse voices at high temperatures.
      let probability = 1 / (1 + Math.exp(-logit * inverse + 0.95 * (1 - inverse)));
      if (guide) probability += anchor * (1 - probability);
      const pick = rng(),
        vNoise = rng() - 0.5,
        drift = rng() - 0.5;
      if (secondary && ghost === 'off') continue;
      if (pick > probability && !(kick && i === 0)) continue;
      const strength = !secondary || ghost === 'bold' ? 1 : ghost === 'light' ? 0.48 : 0.84;
      const velocity = clamp(Math.round((y[8 + voice] + vNoise * 0.16) * 127 * strength), 20, 124);
      const timekeeper = voice >= 2 && voice <= 4;
      if (timekeeper && m.cymbal === 'none') continue;
      const part = timekeeper && m.cymbal === 'ride' ? 4 : voice === 4 && m.cymbal === 'hats' ? 2 : voice;
      hits.push({
        voice: part,
        velocity: guide ? Math.max(88, velocity) : velocity,
        delay: Math.round(clamp(y[16 + voice] + drift * 0.075, -0.32, 0.32) * 1000) / 1000,
      });
    }
    let ticking = false,
      hands = 0;
    const selected = hits
      .sort((a, b) => {
        if (beat % 8 === 4 && anchor === 1 && (a.voice === 1 || b.voice === 1)) return a.voice - b.voice;
        return b.velocity - a.velocity;
      })
      .filter((h) => {
        if (h.voice === 0) return true;
        if (h.voice >= 2 && h.voice <= 4) {
          if (ticking) return false;
          ticking = true;
        }
        return ++hands <= 2;
      });
    for (const h of selected) {
      history[(lookback + i) * 8 + h.voice] = 1;
      if (h.voice === 1) snares++;
      if (h.voice >= 2 && h.voice <= 4) cymbals++;
    }
    groove.push(selected);
  }
  if (m.division === 4) return groove;
  return toGrid(m, groove);
}

// Beat anchors survive every subdivision. Microtiming is measured as a
// fraction of a step, so convert that fraction too. At faster rates use
// the learned hat articulation for softer, seeded interleaved strokes.
function toGrid(m: Melody, raw: DrumHit[][]) {
  const d = m.division;
  const result: DrumHit[][] = Array.from({ length: m.tokens.length }, () => []);
  const roll = randomSequence(m.seed ^ 0x4257381f);
  for (let i = 0; i < result.length; i++) {
    const slot = i % d;
    const pos = (slot * 4) / d;
    const k = Math.floor(i / d) * 4 + (d === 3 ? slot : Math.round(pos));
    if (d > 4 && Math.round((Math.round(pos) * d) / 4) !== slot) {
      const add = (m.density + 1) * 0.085 + ((m.syncopation ?? 50) - 50) * 0.004;
      const key = raw[Math.floor((i * 4) / d)]?.find((h) => h.voice >= 2 && h.voice <= 4);
      if (key && roll() < add) {
        result[i].push({
          voice: key.voice === 3 ? 2 : key.voice,
          velocity: Math.max(20, Math.round(key.velocity * 0.62)),
          delay: 0,
        });
      }
      continue;
    }
    for (const h of raw[k] ?? [])
      result[i].push({ ...h, delay: Math.round(clamp((h.delay * d) / 4, -0.32, 0.32) * 1000) / 1000 });
  }
  return result;
}
