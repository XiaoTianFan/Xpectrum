import { fft } from '../fft';
import {
  chartWidth as w,
  chartHeight as h,
  clamp,
  pitchAt,
  limits,
  validate,
  type Field,
  type Request,
  type Report,
  type Render,
  type Settings,
} from './model';
import { imageMap, thumbnail, type TextureCache } from './image';
import { videoMap } from './videoMap';
import { checkText, pulses } from './text';
import { empty, finish, synthesize, voices, wavetable } from './synthesis';
import { transform } from './transform';
import { contours } from './contours';

// Plot the PCM that will be committed, not the requested magnitudes.
// Bin maxima keep thin partials legible when the band is very wide.
function chart(planes: Float32Array[], s: Settings, rate: number) {
  const size = rate > 60000 ? 4096 : 2048,
    length = planes[0].length;
  const frames = Math.min(w, Math.ceil(length / (size / 8)));
  const re = new Float32Array(size),
    im = new Float32Array(size);
  const win = Float32Array.from({ length: size }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size));
  const bins = Float32Array.from({ length: h + 1 }, (_, i) => (pitchAt(i / h, s) * size) / rate);
  const data = new Float32Array(w * h);
  let peak = 1e-16;
  for (let i = 0; i < frames; i++) {
    const start = Math.floor(((i + 0.5) * length) / frames - size / 2);
    // Analyze stereo power in one complex transform to avoid losing sides.
    for (let j = 0; j < size; j++) {
      re[j] = (planes[0][j + start] ?? 0) * win[j];
      im[j] = (planes[1]?.[j + start] ?? 0) * win[j];
    }
    fft(re, im);
    for (let j = 1; j < size / 2; j++) {
      const k = size - j;
      re[j] = re[j] ** 2 + im[j] ** 2 + re[k] ** 2 + im[k] ** 2;
    }
    for (let j = 0; j < h; j++) {
      const a = bins[j],
        b = bins[j + 1];
      let mag = 0;
      if (b - a < 1) {
        const mid = (a + b) / 2,
          lo = Math.max(1, Math.floor(mid));
        mag = re[lo] + (re[lo + 1] - re[lo]) * clamp(mid - lo);
      } else {
        for (let k = Math.max(1, Math.round(a)); k <= Math.round(b); k++) mag = Math.max(mag, re[k]);
      }
      peak = Math.max(peak, mag);
      const index = (h - 1 - j) * w;
      data.fill(mag, index + Math.round((i * w) / frames), index + Math.round(((i + 1) * w) / frames));
    }
  }
  return { data, peak };
}

// A shared reference makes a reduction visible when switching between
// the original and processed audio, even if the entire band grew quieter.
function color(data: Float32Array, reference: number) {
  const pixels = new Uint8Array(data.length);
  for (let i = 0; i < pixels.length; i++) {
    const left = i % w ? data[i - 1] : data[i],
      right = (i + 1) % w ? data[i + 1] : data[i];
    const power = (left + 2 * data[i] + right) * 0.25;
    pixels[i] = 255 * clamp(1 + Math.log10(power / reference) / 3.5) ** 1.75;
  }
  return pixels;
}

export type RenderCache = TextureCache & {
  original?: { source: Float32Array[]; key: string; chart: ReturnType<typeof chart> };
};
export function render(request: Request, report: Report = () => {}, cache: RenderCache = {}): Render {
  const { material: source, settings, edit } = request;
  const mask = settings.output === 'mask';
  // A mask has one gain value per bin. A stereo pan on a traced voice
  // must not leak into the carrier's left/right balance.
  const s = mask ? { ...settings, width: 0 } : settings;
  const rate = edit?.rate ?? 48000,
    length = edit?.dry[0].length ?? Math.round(rate * s.seconds);
  validate(source.kind, s, rate);
  if ((s.output === 'track') === !!edit) throw Error('Choose the recording to edit.');
  if (length > limits.maxSamples || length / rate > limits.maxSeconds)
    throw Error('Select a shorter section to process.');
  if (length < 16) throw Error('Choose a longer section.');
  const channels = mask ? 1 : (edit?.dry.length ?? (s.width === 0 ? 1 : 2));
  let map: Field, note: string, audio: Float32Array[], image: Render['image'];
  const progress = (n: number) => report(0.2 + 0.45 * clamp(n));
  if (source.kind === 'text' && s.mapping !== 'print') {
    const plan = pulses(checkText(source.text), s, length / rate);
    note = plan.note;
    audio = empty(length, channels);
    voices(plan.list, s, rate, audio, progress);
  } else {
    if (source.kind === 'video') {
      map = videoMap(source, s);
    } else {
      const raster = source.kind === 'text' ? source.glyphs : source;
      if (!raster) throw Error('Typeset the text first.');
      map = imageMap(raster, s, (n) => report(0.2 * n), cache);
      if (source.kind === 'image') image = thumbnail(map);
    }
    if (s.mapping === 'wave' || (s.trace && source.kind !== 'text')) {
      audio = empty(length, channels);
      if (s.mapping === 'wave') wavetable(map, s, rate, audio, progress);
      else contours(map, s, rate, audio, progress);
      map = undefined;
    } else if (!mask) {
      audio = empty(length, channels);
      synthesize(map, s, rate, audio, progress);
    }
  }
  const soundPeak = audio ? finish(audio, rate) : undefined;
  report(0.65);
  const planes = edit ? transform(edit, s, map, audio, (n) => report(0.65 + 0.27 * n)) : audio;
  let peak = 0,
    unchanged = !!edit;
  for (let c = 0; c < planes.length; c++) {
    const plane = planes[c];
    for (let i = 0; i < plane.length; i++) {
      peak = Math.max(peak, Math.abs(plane[i]));
      if (unchanged && plane[i] !== edit.dry[c][i]) unchanged = false;
    }
  }
  if (!Number.isFinite(peak)) throw Error('Non-finite samples. Check the source and frequency range.');
  if (unchanged) note = 'The audio is unchanged. Try another mapping or selection.';
  if (!peak || (s.output === 'layer' && !soundPeak))
    note =
      s.mapping === 'motion'
        ? 'No motion above the threshold. Try Frame brightness.'
        : s.mapping === 'hue'
          ? 'No saturated colors. Try Frame brightness.'
          : 'Silent result. Try a different mapping or frequency range.';
  report(0.94);
  const plotted = chart(planes, s, rate);
  if (edit) {
    const key = [s.low, s.high, s.scale, rate].join('/');
    if (cache.original?.source !== edit.dry || cache.original.key !== key) {
      cache.original = { source: edit.dry, key, chart: chart(edit.dry, s, rate) };
    }
  } else cache.original = undefined;
  const dry = cache.original?.chart;
  const reference = Math.max(plotted.peak, dry?.peak ?? 0);
  const pixels = color(plotted.data, reference);
  const originalChart = dry && color(dry.data, reference);
  report(1);
  return { rate, planes, peak, chart: pixels, originalChart, image, note, unchanged };
}
