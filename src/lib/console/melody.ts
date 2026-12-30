import { type Pulse, beatAt, beatsBetween } from './tempo';
// Browser-only inference for the quantized recurrent network trained in
// dsp/pattern. Weights are decoded only on first use by the MIDI compiler.
import { guideDegree } from './sparksTypes';
import { MELODY_WEIGHTS } from './melodyWeights';
import type { MidiNote } from './instrument';
import { clamp } from './model';
import type { Melody } from './midiDevices';
import { nearestDegree, randomSequence, scales } from './tonality';

const width = 64;
const fields = [23, 22, 23, 23, 16, 5, 4, 2];
const columns = fields.reduce((a, b) => a + b);
const vocabulary = 23;
const rows = 3 * width;
function unpack() {
  const bytes = Uint8Array.from(atob(MELODY_WEIGHTS), (c) => c.charCodeAt(0));
  const view = new DataView(bytes.buffer);
  let pos = 0;
  function f32(n: number) {
    const values = new Float32Array(n);
    for (let i = 0; i < n; i++, pos += 4) values[i] = view.getFloat32(pos, true);
    return values;
  }
  function matrix(output: number, input: number, transpose = false) {
    const scales = f32(output),
      result = new Float32Array(output * input);
    for (let row = 0; row < output; row++)
      for (let col = 0; col < input; col++)
        result[transpose ? col * output + row : row * input + col] = view.getInt8(pos++) * scales[row];
    return result;
  }
  const input = matrix(rows, columns, true);
  const hidden = matrix(rows, width);
  const inputBias = f32(rows);
  const recurrentBias = f32(rows);
  const head = matrix(vocabulary, width);
  const bias = f32(vocabulary);
  if (pos !== bytes.byteLength) throw new Error('Invalid local melody weights.');
  return { input, hidden, inputBias, recurrentBias, head, bias };
}
let cached: ReturnType<typeof unpack>;
const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));

// One recurrent state per generation. Only eight active one-hot features
// are looked up at each step. Reuse all gate buffers across the phrase.
export function melodyNetwork(state = new Float32Array(width)) {
  const { input, hidden, inputBias, recurrentBias, head, bias } = (cached ??= unpack());
  const x = new Float32Array(rows),
    h = new Float32Array(rows);
  const logits = new Float32Array(vocabulary);
  function linear(weights: Float32Array, b: Float32Array, out: Float32Array) {
    // Four independent rows share the same input load. Keep each row's
    // summation order and its single float32 store identical to scalar
    // inference so threshold decisions and seeded notes stay reproducible.
    let i = 0;
    for (; i + 3 < out.length; i += 4) {
      let a = b[i],
        c = b[i + 1],
        d = b[i + 2],
        e = b[i + 3];
      for (let j = 0, k = i * width; j < width; j++, k++) {
        const v = state[j];
        a += weights[k] * v;
        c += weights[k + width] * v;
        d += weights[k + 2 * width] * v;
        e += weights[k + 3 * width] * v;
      }
      out[i] = a;
      out[i + 1] = c;
      out[i + 2] = d;
      out[i + 3] = e;
    }
    for (; i < out.length; i++) {
      let sum = b[i];
      for (let j = 0; j < width; j++) sum += weights[i * width + j] * state[j];
      out[i] = sum;
    }
  }
  return (features: readonly number[]) => {
    x.set(inputBias);
    for (let index = 0, base = 0; index < fields.length; index++) {
      const slot = (base + features[index]) * rows;
      for (let j = 0; j < rows; j++) x[j] += input[slot + j];
      base += fields[index];
    }
    linear(hidden, recurrentBias, h);
    for (let i = 0; i < width; i++) {
      const reset = sigmoid(x[i] + h[i]);
      const update = sigmoid(x[i + width] + h[i + width]);
      const candidate = Math.tanh(x[i + 2 * width] + reset * h[i + 2 * width]);
      state[i] = candidate + update * (state[i] - candidate);
    }
    linear(head, bias, logits);
    return logits;
  };
}

// Encode up to two bars of the highest voice, retaining the rhythm
// of the performance, including ties and rests. No file leaves the tab.
export function promptTokens(notes: readonly MidiNote[], m: Melody, bpm: Pulse, beats: number) {
  if (!notes.length || m.prompt === 'fresh') return [];
  const dt = 1 / m.division,
    bar = beats * m.division;
  let end = 0;
  for (const n of notes) end = Math.max(end, n.start + n.duration);
  const stop = Math.ceil(beatAt(bpm, end) / dt / bar - 1e-7) * bar;
  const start = Math.max(0, stop - 2 * bar);
  const tokens = new Array<number>(stop - start).fill(0);
  const heights = new Array<number>(tokens.length).fill(-1);
  for (const n of notes) {
    let i = Math.round(beatAt(bpm, n.start) / dt) - start;
    const last = Math.min(tokens.length, Math.max(i + 1, Math.round(beatAt(bpm, n.start + n.duration) / dt) - start));
    if (last <= 0 || i >= tokens.length) continue;
    i = Math.max(0, i);
    const p = clamp(nearestDegree(n.pitch, m.root, m.scale) + 9, 2, 22);
    for (let k = i; k < last; k++)
      if (n.pitch > heights[k]) {
        heights[k] = n.pitch;
        tokens[k] = k === i ? p : 1;
      }
  }
  for (let i = 1; i < tokens.length; i++)
    if (tokens[i] === 1 && heights[i - 1] !== heights[i])
      tokens[i] = clamp(nearestDegree(heights[i], m.root, m.scale) + 9, 2, 22);
  return tokens;
}

export type Primer = {
  tokens: number[];
  warm: { state: Float32Array; last: number }[];
};
export function generateMelody(m: Melody, bpm: Pulse, beats: number, prompt: readonly MidiNote[] = [], cue?: Primer) {
  // Only density can alter the recurrent inputs during an automated
  // repeat. Store the state *before* its first generated token. Clone it
  // so two repeats, seeks or previews can never advance one another.
  const initial = cue?.warm[m.density];
  const state = initial?.state.slice() ?? new Float32Array(width);
  const net = melodyNetwork(state),
    rng = randomSequence(m.seed);
  const history = cue ? cue.tokens.slice() : promptTokens(prompt, m, bpm, beats);
  const primer = history.length;
  const bar = beats * m.division,
    count = m.tokens.length;
  const minor = Number(scales[m.scale][2] === 3);
  const weights = new Float64Array(vocabulary);
  let last = initial?.last ?? 0;
  for (let i = initial ? primer : 0; i < primer + count; i++) {
    if (i === primer && primer && cue && !initial) cue.warm[m.density] = { state: state.slice(), last };
    const prev = history[i - 1] ?? 0;
    if (prev > 1) last = prev - 1;
    const y = net([
      prev,
      last,
      history[i - bar] ?? 0,
      history[i - 2 * bar] ?? 0,
      Math.floor(((i % bar) * 16) / bar),
      m.density,
      m.division - 1,
      minor,
    ]);
    if (i < primer) continue;
    const start = i === primer;
    const pos = i - primer,
      beat = pos / m.division;
    const u = pos / (count - 1),
      contour = m.contour;
    const target =
      !contour || contour === 'free'
        ? undefined
        : 9 +
          (contour === 'rise'
            ? u
            : contour === 'fall'
              ? 1 - u
              : contour === 'arch'
                ? Math.sin(Math.PI * u)
                : 0.5 - 0.5 * Math.cos(4 * Math.PI * u)) *
            Math.min(9, m.span ?? 9);
    const guide = guideDegree(m.guide, beat + beatsBetween(bpm, m.guide?.start ?? 0, m.start));
    let total = 0;
    for (let k = 0; k < vocabulary; k++) {
      // Constrain the sampler to playable phrases. The first attack cannot
      // be a continuation of an unheard note in the prompt.
      if ((k < 2 && start) || (k === 1 && prev === 0) || (k >= 2 && m.span != null && Math.abs(k - 9) > m.span)) {
        weights[k] = 0;
        continue;
      }
      let logit = y[k];
      if (k >= 2) {
        const degree = (k - 2) % 7;
        const relative = (degree - guide + 7) % 7;
        const chord = relative === 0 || relative === 2 || relative === 4;
        if (i % bar === 0 && chord) logit += 0.65;
        if (m.guide || m.pull)
          logit += (((chord ? 1 : -1) * (m.pull ?? 65)) / 100) * (pos % m.division === 0 ? 1.9 : 0.52);
        if (target !== undefined) logit += 1.4 - 0.54 * Math.abs(target - k);
        if (m.motif && i >= bar && history[i - bar] === k) logit += m.motif * 0.042;
        if (start) logit -= Math.abs(k - 11) * 0.12;
        logit += (m.density - 2) * 0.24;
      }
      weights[k] = Math.exp((logit * 100) / m.temperature);
      total += weights[k];
    }
    let draw = rng() * total,
      choice = 0;
    while (choice + 1 < vocabulary && (draw -= weights[choice]) >= 0) choice++;
    history.push(choice);
  }
  return history.slice(primer);
}
