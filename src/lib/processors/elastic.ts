import { audioMargins } from './prediction';
import type { createStretch } from '../dsp/stretch';
import { matchEnvelope } from './stretchPower';
import { PcmAudio } from '../dsp/pcm';
import { flat, mapTime, type Pitch, type Point } from './warp';
import { tapeReader, loadRate, type Converter } from './varispeed';

export type StretchJob = {
  out: Float32Array[];
  offset: number;
  start: number;
  end: number;
  progress: (n: number) => void;
};
type Draw = (job: StretchJob) => void;
type Clock = Point[];

const integral = (h: number) => (h ? Math.expm1(h) / h : 1);

// y is always editor time, x is elapsed time at a processing stage.
// Shift the common upward part with one bandlimited conversion first.
// Leave all modulation to the final converter: the phase vocoder then
// sees the original notes, even in a very fast slide through unison.
// The final sampling speed is the exact integral's derivative, so a
// straight line in semitones produces an exponential frequency sweep.
function pitchClocks(pitch: Pitch, duration: number) {
  const base = pitch.semitones + pitch.cents / 100;
  const line = pitch.automate && pitch.line.length >= 2 ? pitch.line : flat();
  let floor = Infinity;
  for (const p of line) floor = Math.min(floor, p.y + base);
  const ratio = 2 ** (Math.max(0, floor) / 12);
  const input: Clock = [{ x: 0, y: 0 }],
    output: Clock = [{ x: 0, y: 0 }];
  for (let j = 1; j < line.length; j++) {
    const a = line[j - 1],
      b = line[j];
    const last = output.at(-1);
    const time = b.x * duration;
    if (time <= last.y) continue;
    const h = ((b.y - a.y) * Math.LN2) / 12;
    if (h) last.logSpeedRatio = h;
    input.push({ x: time / ratio, y: time });
    output.push({ x: last.x + (((time - last.y) * 2 ** ((a.y + base) / 12)) / ratio) * integral(h), y: time });
  }
  return { input, output };
}
// Log speed is linear between automation knots. Interpolating it rather
// than the durations keeps every stage inside [1/2,2] locally, including
// for a short fast passage on an otherwise unmodified timeline.
function staged(input: Clock, output: Clock) {
  const segments = input.slice(0, -1).map((a, j) => {
    const b = input[j + 1],
      c = output[j],
      d = output[j + 1];
    const h = a.logSpeedRatio ?? 0,
      g = c.logSpeedRatio ?? 0;
    const u = Math.log((b.x - a.x) / (b.y - a.y) / integral(h));
    const v = Math.log((d.x - c.x) / (d.y - c.y) / integral(g));
    return { u, v, h, g, length: b.y - a.y };
  });
  let shift = 0;
  for (const { u, v, h, g } of segments) shift = Math.max(shift, Math.abs(u - v), Math.abs(u + h - v - g));
  if (!Number.isFinite(shift) || shift > 4 * Math.LN2) throw Error('Invalid time map. Move the points farther apart.');
  const count = Math.max(1, Math.ceil(shift / Math.LN2 - 1e-6));
  const clocks = [input];
  for (let k = 1; k < count; k++) {
    const f = k / count,
      clock: Clock = [{ x: 0, y: 0 }];
    for (let j = 0; j < segments.length; j++) {
      const { u, v, h, g, length } = segments[j];
      const a = clock.at(-1),
        s = h + (g - h) * f;
      if (s) a.logSpeedRatio = s;
      clock.push({ x: a.x + Math.exp(u + (v - u) * f) * length * integral(s), y: input[j + 1].y });
    }
    clocks.push(clock);
  }
  clocks.push(output);
  return clocks;
}

// A four-octave edit can have several stages. Only the overlap and
// neighboring PCM pages are resident, regardless of recording length.
// Keep the pre-roll and lookahead plus three offline batches cached
// when the reader switches channels or measures the input envelope.
function intermediate(src: PcmAudio, duration: number, draw: Draw, block: number, page: number) {
  const length = Math.max(1, Math.round(duration * src.sampleRate));
  return PcmAudio.stream(
    src.sampleRate,
    src.numberOfChannels,
    length,
    page,
    (start, n) => {
      const out = src.planes.map(() => new Float32Array(n));
      draw({ out, offset: start, start, end: start + n, progress: () => {} });
      return out;
    },
    'continuous',
    Math.max(8, Math.ceil((block * 8 + 3 * 4096) / page) + 4),
  );
}

export async function elasticReader(
  audio: PcmAudio,
  map: Point[],
  pitch: Pitch | undefined,
  init: typeof createStretch,
  converter?: Converter,
) {
  const { input, output }: { input: Clock; output: Clock } = pitch
    ? pitchClocks(pitch, audio.duration)
    : { input: map, output: map.map((p) => ({ x: p.y, y: p.y })) };
  const clocks = staged(input, output);
  const engines = await Promise.all(clocks.slice(1).map(() => init()));
  const span = input.at(-1).x;
  const effectiveRate = audio.sampleRate * (pitch ? span / audio.duration : 1);
  const block = 2 ** Math.min(14, Math.max(9, Math.ceil(Math.log2(effectiveRate * 0.08))));
  let src = audio;
  if (pitch && span < audio.duration - 1e-12) {
    const map = [
      { x: 0, y: 0 },
      { x: audio.duration, y: span },
    ];
    src = intermediate(audio, span, tapeReader(audio, map, (converter ??= await loadRate())), block, 1024);
  }
  const post = pitch && output.some((p) => Math.abs(p.x - p.y) > 1e-12 || p.logSpeedRatio);
  for (let j = 1; j < clocks.length; j++) {
    const a = clocks[j - 1],
      b = clocks[j];
    const duration = b.at(-1).x;
    // One byte per synthesis hop (about 75 bytes/second at 48 kHz).
    const hop = (block * 5) / 32;
    const confidence = new Uint8Array(Math.ceil((duration * src.sampleRate) / hop) + 1);
    const raw = spectralReader(src, engines[j - 1], a, b, block, hop, confidence);
    // Read half a four-hop batch per page. Preparing the envelope
    // after a seek can otherwise trigger a whole extra FFT batch.
    const wet = intermediate(src, duration, raw, block, 2 * hop);
    const draw = matchEnvelope(src, wet, a, b, block, hop, confidence);
    if (j === clocks.length - 1 && !post) return draw;
    src = intermediate(src, duration, draw, block, 2048);
  }
  return tapeReader(src, output, converter ?? (await loadRate()));
}

type ElasticApi = {
  memory: WebAssembly.Memory;
  init(block: number, hop: number, channels: number): number;
  run(second: number, third: number, fourth: number, reset: boolean, dt: number): number;
};

function spectralReader(
  src: PcmAudio,
  engine: WebAssembly.Instance,
  input: Clock,
  output: Clock,
  block: number,
  hop: number,
  confidence: Uint8Array,
): Draw {
  const rate = src.sampleRate,
    channels = src.numberOfChannels;
  const step = block + 8 * hop,
    len = 4 * hop;
  const api = engine.exports as unknown as ElasticApi;
  const source = api.init(block, hop, channels);
  let next = -1,
    position = -1,
    lastRead = 0,
    buffer = 0;
  // Map frame centers. Each frame also needs a second analysis window
  // one synthesis hop earlier. Include both in the input slice.
  const at = (p: number) =>
    Math.round(mapTime(input, mapTime(output, (p + block * 0.5) / rate), true) * rate) - block * 0.5 - hop;
  const boundary = audioMargins(src, block * 2, block * 2);
  const part = (a: number, b: number) => new Float32Array(api.memory.buffer, a, b);
  return ({ out, offset, start, end }: StretchJob) => {
    const seek = next !== start;
    // Prime overlap on a fixed grid even on a random seek. A partial
    // read can reuse the last four-hop result until it is exhausted.
    if (seek) position = Math.floor((start - block) / hop) * hop;
    let reset = seek;
    while (true) {
      const p = position;
      if (!reset && p > start) {
        const a = Math.max(start, p - len),
          b = Math.min(end, p);
        for (let c = 0; c < channels; c++) out[c].set(part(buffer + 4 * (c * len + a - (p - len)), b - a), a - offset);
      }
      if (p >= end) break;
      const s = at(p),
        t = at(p + hop) - s,
        u = at(p + 2 * hop) - s,
        v = at(p + 3 * hop) - s;
      const x = Math.max(0, s),
        y = Math.min(src.length, s + v + hop + block);
      for (let c = 0; c < channels; c++) {
        const dst = part(source + c * step * 4, step);
        const last = s + v + hop + block;
        if (s < 0 || y < last) {
          dst.fill(0);
          if (s < 0 && last > -2 * block) {
            const from = Math.max(-2 * block, s),
              until = Math.min(0, last);
            dst.set(boundary(c, false).subarray(2 * block + from, 2 * block + until), from - s);
          }
          if (last > src.length && s < src.length + 2 * block) {
            const begin = Math.max(src.length, s);
            dst.set(boundary(c, true).subarray(begin - src.length, last - src.length), begin - s);
          }
        }
        if (y > x) src.copyTo(dst, x - s, c, x, y - x);
      }
      buffer = api.run(t, u, v, reset, reset ? 0 : s - lastRead);
      lastRead = s + v;
      // The four floats after the PCM planes track periodicity at
      // frame centers. Frame centers are 3.2 hops from their starts.
      const status = part(buffer + 4 * channels * len, 4);
      for (let k = 0; k < 4; k++) {
        const index = p / hop + k + Math.floor(block / (2 * hop));
        if (index >= 0 && index < confidence.length) confidence[index] = Math.round(status[k] * 255);
      }
      reset = false;
      position += len;
    }
    next = end;
  };
}
