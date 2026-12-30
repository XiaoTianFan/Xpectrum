import { fft } from '../fft';
import { clamp, field, type Gray, type Field, type Raster, type Settings, type Report } from './model';

const linear = Float32Array.from({ length: 256 }, (_, i) => {
  const v = i / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
});
export function grayscale(r: number, g: number, b: number, gray: Gray) {
  switch (gray) {
    case 'red':
      return r / 255;
    case 'green':
      return g / 255;
    case 'blue':
      return b / 255;
    case 'mean':
      return (r + g + b) / 765;
    case 'lightness':
      return (Math.max(r, g, b) + Math.min(r, g, b)) / 510;
    case 'saturation':
      return (Math.max(r, g, b) - Math.min(r, g, b)) / 255;
    case 'linear':
      return 0.2126 * linear[r] + 0.7152 * linear[g] + 0.0722 * linear[b];
    case 'luma':
      return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  }
}

function picture(source: Raster, settings: Settings) {
  const { width: w, height: h, rgba } = source;
  const out = field(w, h);
  const edges = settings.mapping === 'edges';
  for (let x = 0; x < w; x++)
    for (let y = 0; y < h; y++) {
      const p = (x + (h - 1 - y) * w) * 4;
      const l = grayscale(rgba[p], rgba[p + 1], rgba[p + 2], settings.gray);
      // Inversion must never turn a transparent background into a loud signal.
      out.energy[x * h + y] =
        (rgba[p + 3] / 255) * (settings.invert && !edges && settings.mapping !== 'fft' ? 1 - l : l);
    }
  if (edges) {
    const e = out.energy.slice();
    // Sobel, with clamped neighbors so the frame itself adds no border.
    for (let x = 0; x < w; x++)
      for (let y = 0; y < h; y++) {
        const a = Math.max(0, x - 1) * h,
          c = x * h,
          b = Math.min(w - 1, x + 1) * h;
        const lo = Math.max(0, y - 1),
          hi = Math.min(h - 1, y + 1);
        const dx = e[b + lo] + 2 * e[b + y] + e[b + hi] - e[a + lo] - 2 * e[a + y] - e[a + hi];
        const dy = e[a + hi] + 2 * e[c + hi] + e[b + hi] - e[a + lo] - 2 * e[c + lo] - e[b + lo];
        const m = clamp(Math.sqrt(dx * dx + dy * dy) * 0.6);
        out.energy[c + y] = ((settings.invert ? 1 - m : m) * rgba[(x + (h - 1 - y) * w) * 4 + 3]) / 255;
      }
  }
  return out;
}

function reflect(x: number, n: number) {
  x = Math.abs(x) % (n * 2);
  return x < n ? x : n * 2 - 1 - x;
}

// Local, separable 2D FFT. Pool squared magnitudes in radial bins from
// broad shapes to fine detail. Averaging columns or taking a 1D FFT
// would lose e.g. one orientation of a striped pattern.
export function spatial(source: Field, s: Settings, report: Report) {
  const n = s.tile,
    half = n >> 1;
  const { width: w, height: h, energy: e } = source;
  const width = Math.min(193, Math.max(2, Math.ceil(w / (n / 6))));
  const result = field(width, half);
  const win = Float64Array.from({ length: n }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / n));
  const re = new Float64Array(n * n),
    im = new Float64Array(n * n);
  const row = new Float64Array(n),
    col = new Float64Array(n);
  const weights = new Float32Array(n * n),
    radial = new Uint16Array(n * n);
  const counts = new Float32Array(half);
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const x = Math.min(i, n - i),
        y = Math.min(j, n - j);
      const radius = Math.sqrt(x * x + y * y),
        bin = Math.round(radius) - 1;
      if (bin < 0 || bin >= half) continue;
      const weight = s.focus === 'all' ? 1 : ((s.focus === 'horizontal' ? y : x) / radius) ** 4;
      const p = n * j + i;
      weights[p] = weight;
      radial[p] = bin;
      counts[bin] += weight;
    }
  const rows = Math.max(1, Math.round(h / half) - 1);
  let peak = 0;
  for (let t = 0; t < width; t++) {
    const x = Math.round(((w - 1) * t) / (width - 1)) - half,
      offset = t * half;
    for (let v = 0; v < rows; v++) {
      const y = Math.round(((v + 1) * h) / (rows + 1)) - half;
      let mean = 0;
      for (let i = 0; i < n; i++) {
        const start = reflect(x + i, w) * h;
        for (let j = 0; j < n; j++) {
          const p = i * n + j;
          mean += (re[p] = e[start + reflect(y + j, h)]) * win[i] * win[j];
        }
      }
      mean /= half * half;
      im.fill(0);
      for (let i = 0; i < n; i++) {
        const a = i * n;
        for (let j = 0; j < n; j++) re[a + j] = (re[a + j] - mean) * win[i] * win[j];
        fft(re.subarray(a, a + n), im.subarray(a, a + n));
      }
      for (let j = 0; j < n; j++) {
        for (let i = 0; i < n; i++) {
          row[i] = re[i * n + j];
          col[i] = im[i * n + j];
        }
        fft(row, col);
        for (let i = 0; i < n; i++) {
          const p = j * n + i;
          result.energy[offset + radial[p]] += (row[i] * row[i] + col[i] * col[i]) * weights[p];
        }
      }
    }
    for (let b = 0; b < half; b++) {
      const magnitude = Math.sqrt(result.energy[offset + b] / (rows * Math.max(1, counts[b]))) / (half * half);
      // Soft compression reveals texture underneath high-energy wide shapes.
      const energy = magnitude < 1e-7 ? 0 : Math.log1p(320 * magnitude);
      result.energy[offset + b] = energy;
      peak = Math.max(peak, energy);
    }
    if (!(t % 8)) report(t / width);
  }
  if (peak) for (let i = 0; i < result.energy.length; i++) result.energy[i] /= peak;
  return result;
}

// A worker owns one immutable input at a time. The expensive transform
// depends on the lattice, grayscale and orientation only. Reuse it even
// when auditioning different durations, contrasts or pitch ranges.
export type TextureCache = { texture?: { source: Raster; key: string; map: Field; coverage: Float32Array } };
export function imageMap(source: Raster, s: Settings, report: Report, cache: TextureCache = {}) {
  let map: Field;
  if (s.mapping === 'fft') {
    const key = [s.gray, s.tile, s.focus].join('/');
    if (cache.texture?.source !== source || cache.texture.key !== key) {
      const transformed = spatial(picture(source, s), s, report);
      const coverage = new Float32Array(transformed.width);
      for (let t = 0; t < transformed.width; t++) {
        const x = Math.round(((source.width - 1) * t) / (transformed.width - 1));
        let alpha = 0;
        for (let y = 0; y < source.height; y++) alpha += source.rgba[4 * (y * source.width + x) + 3];
        coverage[t] = alpha / (255 * source.height);
      }
      cache.texture = { key, source, map: transformed, coverage };
    }
    const { map: raw, coverage } = cache.texture;
    map = { ...raw, energy: raw.energy.slice() };
    if (s.invert)
      for (let i = 0; i < map.energy.length; i++)
        map.energy[i] = (1 - map.energy[i]) * coverage[Math.floor(i / map.height)];
  } else map = picture(source, s);
  if (s.contrast !== 1) for (let i = 0; i < map.energy.length; i++) map.energy[i] **= s.contrast;
  return map;
}

export function thumbnail(map: Field) {
  const { width, height, energy } = map;
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let x = 0; x < width; x++)
    for (let y = 0; y < height; y++) {
      const p = (y * width + x) * 4;
      pixels[p] = pixels[p + 1] = pixels[p + 2] = 255 * energy[x * height + height - 1 - y];
      pixels[p + 3] = 255;
    }
  return { width, height, pixels };
}
