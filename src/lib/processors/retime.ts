import type initStretch from 'virtual:offline-stretch';
import { bestLag } from '../dsp/playbackRate';
import type { SampleSpan } from '../dsp/audition';
import type { Progress } from './repair';
import { makeWarp, mapTime, segment, type Pitch, type Stretch, type Point } from './warp';

type Job = {
  src: Float32Array[];
  out: Float32Array[];
  map: Point[];
  rate: number;
  start: number;
  end: number;
  progress: Progress;
};

async function spectral(job: Job, init: typeof initStretch, pitch?: Pitch) {
  const { src, out, map, rate, start, end, progress } = job;
  const wasm = await init();
  wasm._main();
  wasm._presetDefault(src.length, rate);
  const delay = wasm._outputLatency(),
    size = wasm._inputLatency() + delay;
  const base = wasm._setBuffers(src.length, size);
  const page = (c: number) => new Float32Array(wasm.HEAP8.buffer, base + 4 * c * size, size);
  // Prime the synthesis window before the edit boundary. The read cursor
  // includes both transform latencies, even with a nonuniform time map.
  const block = Math.min(256, Math.round(rate * 0.005));
  for (let p = start - delay; p < end; p += block) {
    const t = (p + delay) / rate;
    const k = segment(map, t, true);
    const speed = (map[k + 1].x - map[k].x) / (map[k + 1].y - map[k].y);
    const at = Math.round(mapTime(map, t, true) * rate) - delay;
    const shift = pitch
      ? pitch.semitones +
        pitch.cents / 100 +
        (pitch.automate ? mapTime(pitch.line, Math.max(0, Math.min(1, (t * rate) / src[0].length))) : 0)
      : 0;
    wasm._setTransposeSemitones(shift, 0.5);
    for (let c = 0; c < src.length; c++) {
      const dst = page(c);
      const a = Math.max(0, at),
        b = Math.min(src[c].length, at + size);
      if (b - a !== size) dst.fill(0);
      if (a < b) dst.set(src[c].subarray(a, b), a - at);
    }
    const n = Math.min(block, end - p);
    wasm._seek(size, speed);
    wasm._process(0, n);
    for (let c = 0; c < src.length; c++)
      if (p + n > start) {
        out[c].set(page(c + src.length).subarray(Math.max(0, start - p), n), Math.max(start, p));
      }
    if ((p - start + delay) % (64 * block) === 0) progress(Math.max(0, (p - start) / (end - start)));
  }
}

// Short linked waveform overlaps avoid smearing percussive hits over an FFT
// window. Reuse the transport's normalized cross-correlation lag search.
function rhythm({ src, out, map, rate, start, end, progress }: Job) {
  const hop = Math.round(rate * 0.012);
  const tail = src.map(() => new Float32Array(hop));
  const work = src.map(() => new Float32Array(hop * 3));
  const mix = Float32Array.from({ length: hop }, (_, j) => 0.5 - 0.5 * Math.cos((Math.PI * j) / hop));
  for (let p = start; p < end; p += hop) {
    const center = Math.round(mapTime(map, p / rate, true) * rate);
    const first = Math.max(0, center - Math.floor(hop / 2));
    const limit = Math.min(hop, Math.max(0, src[0].length - first - hop));
    for (let c = 0; c < src.length; c++) {
      work[c].fill(0);
      work[c].set(src[c].subarray(first, first + 3 * hop));
    }
    const lag =
      p === start
        ? center - first
        : bestLag(tail, work, Math.min(limit, center - first), limit, Math.max(1, Math.round(rate / 8000)));
    for (let c = 0; c < src.length; c++) {
      for (let j = 0; j < Math.min(hop, end - p); j++) {
        const a = p === start ? 1 : mix[j];
        out[c][p + j] = work[c][lag + j] * a + tail[c][j] * (1 - a);
      }
      tail[c].set(work[c].subarray(lag + hop, lag + 2 * hop));
    }
    if ((p - start) % (hop * 32) === 0) progress((p - start) / (end - start));
  }
}

// Varispeed uses bandlimited resampling. Cache fractional-delay filters for
// the current segment only, reducing the cutoff for faster segments.
function tape({ src, out, map, rate, start, end, progress }: Job) {
  const radius = 40,
    phases = 512;
  const highCut = (k: number) =>
    k < 0 || k >= map.length - 1 ? 1 : 0.94 / Math.max(1, (map[k + 1].x - map[k].x) / (map[k + 1].y - map[k].y));
  for (let k = 0; k < map.length - 1; k++) {
    const a = map[k],
      b = map[k + 1],
      speed = (b.x - a.x) / (b.y - a.y);
    const left = Math.max(start, Math.round(a.y * rate)),
      right = Math.min(end, Math.round(b.y * rate));
    const cache: Float32Array[] = [];
    const mid = highCut(k),
      before = Math.min(mid, highCut(k - 1)),
      after = Math.min(mid, highCut(k + 1));
    for (let p = left; p < right; p++) {
      const position = a.x * rate + (p - a.y * rate) * speed;
      const center = Math.floor(position),
        phase = Math.round((position - center) * phases);
      // Transition the anti-alias filter on the slower side of each pin.
      const cutoff = Math.min(
        mid,
        before + ((mid - before) * (p - left)) / radius,
        after + ((mid - after) * (right - p)) / radius,
      );
      const key = cutoff === mid ? phase : phases + 1;
      if (key !== phase || !cache[key]) {
        let sum = 0;
        const taps = Float32Array.from({ length: 2 * radius + 1 }, (_, j) => {
          const x = Math.PI * (j - radius - phase / phases);
          const value = (x ? Math.sin(cutoff * x) / x : cutoff) * (0.5 + 0.5 * Math.cos(x / radius));
          sum += value;
          return value;
        });
        cache[key] = taps.map((t) => t / sum);
      }
      const taps = cache[key];
      for (let c = 0; c < src.length; c++) {
        let value = 0;
        for (let j = 0; j < taps.length; j++) value += taps[j] * (src[c][center - radius + j] ?? 0);
        out[c][p] = value;
      }
      if (p % 32768 === 0) progress((p - start) / (end - start));
    }
  }
}

export async function retime(
  src: Float32Array[],
  rate: number,
  opt: Pitch | Stretch,
  span: SampleSpan,
  progress: Progress,
  init: typeof initStretch,
) {
  const length = src[0].length;
  const map =
    opt.kind === 'stretch'
      ? makeWarp(opt, span, rate, length)
      : [
          { x: 0, y: 0 },
          { x: length / rate, y: length / rate },
        ];
  const size = Math.round(map.at(-1).y * rate);
  if (size * src.length > 160_000_000)
    throw Error('The result is too large. Shorten the range or reduce its duration.');
  if (opt.kind === 'stretch' && map.every((p) => Math.abs(p.x - p.y) < 1e-9)) return { planes: src, map: undefined };
  if (
    opt.kind === 'pitch' &&
    opt.semitones + opt.cents / 100 === 0 &&
    (!opt.automate || opt.line.every((p) => !p.y))
  ) {
    return { planes: src, map: undefined };
  }
  const { start } = span,
    end = size - (length - span.end);
  for (let i = 1; i < map.length; i++) {
    const ratio = (map[i].y - map[i - 1].y) / (map[i].x - map[i - 1].x);
    if (!(ratio >= 0.12499 && ratio <= 8.00001))
      throw Error('Move pins farther apart. Each interval supports ⅛× to 8× duration.');
  }
  const out = src.map((x) => {
    const y = new Float32Array(size);
    y.set(x.subarray(0, start));
    y.set(x.subarray(span.end), end);
    return y;
  });
  const job = { src, out, map, rate, start, end, progress };
  if (opt.kind === 'stretch' && !opt.preserve) tape(job);
  else if (opt.kind === 'stretch' && opt.algorithm === 'rhythm') rhythm(job);
  else await spectral(job, init, opt.kind === 'pitch' ? opt : undefined);
  const fade = Math.min(Math.round(rate * 0.005), Math.floor(Math.min(end - start, span.end - start) / 2));
  // Match the unmodified samples at both splice points inside the edit.
  for (let c = 0; c < out.length; c++)
    for (let i = 0; i < fade; i++) {
      const a = 0.5 + 0.5 * Math.cos((Math.PI * i) / fade);
      if (start > 0) out[c][start + i] += a * (src[c][start + i] - out[c][start + i]);
      if (end < size) out[c][end - i - 1] += a * (src[c][span.end - i - 1] - out[c][end - i - 1]);
    }
  return { planes: out, map: opt.kind === 'stretch' ? map : undefined };
}
