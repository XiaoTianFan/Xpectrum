import { clamp, field, type Field, type Film, type Settings } from './model';

// One column per sampled video instant, no interleaved audio. The time axis
// never becomes a succession of unrelated, hard-cut still-image sweeps.
export const frameWidth = 128,
  frameHeight = 112;
export function film(columns: number, seconds: number): Film {
  const slices = 32;
  const map = () => field(columns, frameHeight, true);
  return {
    kind: 'video',
    seconds,
    motion: map(),
    exposure: map(),
    hue: map(),
    slices,
    slits: new Uint8Array(columns * slices * frameHeight),
  };
}

export function measureFrame(target: Film, frame: number, pixels: Uint8ClampedArray, last?: Uint8ClampedArray) {
  const { motion, exposure, hue, slices, slits } = target;
  const w = frameWidth,
    h = frameHeight,
    base = frame * h,
    span = w / slices;
  for (let y = 0; y < h; y++) {
    const k = base + h - 1 - y;
    let slice = 0;
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4,
        r = pixels[i],
        g = pixels[i + 1],
        b = pixels[i + 2];
      const light = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const p = (2 * x) / (w - 1) - 1;
      exposure.energy[k] += light;
      exposure.pan[k] += light * p;
      slice += light;
      if ((x + 1) % span === 0) {
        slits[k * slices + Math.floor(x / span)] = Math.round(slice / span);
        slice = 0;
      }
      if (last) {
        // RGB distance preserves motion at equal luma. Use the same
        // measurement for position so the stereo image follows the action.
        const d = Math.sqrt(((r - last[i]) ** 2 + (g - last[i + 1]) ** 2 + (b - last[i + 2]) ** 2) / 3);
        motion.energy[k] += d;
        motion.pan[k] += d * p;
      }
      const hi = Math.max(r, g, b),
        chroma = hi - Math.min(r, g, b);
      if (chroma < 5) continue;
      const t = hi === r ? (g - b) / chroma : hi === g ? (b - r) / chroma + 2 : (r - g) / chroma + 4;
      const index = base + Math.min(h - 1, Math.floor(((t < 0 ? t + 6 : t) * h) / 6));
      hue.energy[index] += chroma;
      hue.pan[index] += chroma * p;
    }
  }
  for (const m of [motion, exposure, hue]) {
    for (let j = base; j < base + h; j++) {
      const total = m.energy[j];
      m.pan[j] = total > 0 ? clamp(m.pan[j] / total, -1, 1) : 0;
      m.energy[j] = total / (255 * w);
    }
  }
}

export function videoMap(f: Film, s: Settings): Field {
  const { width, height } = f.motion;
  const out = field(width, height, true);
  const source = s.mapping === 'motion' ? f.motion : s.mapping === 'hue' ? f.hue : f.exposure;
  const x = s.slit * 0.01 * (f.slices - 1),
    a = Math.floor(x),
    mix = x - a;
  for (let k = 0; k < out.energy.length; k++) {
    let value = source.energy[k];
    out.pan[k] = source.pan[k];
    if (s.mapping === 'slit') {
      const i = k * f.slices + a;
      value = (f.slits[i] * (1 - mix) + (mix ? f.slits[i + 1] * mix : 0)) / 255;
      out.pan[k] = s.slit / 50 - 1;
    } else if (s.mapping === 'motion') {
      value = Math.sqrt(clamp((value - s.threshold * 0.01) * 3));
    } else if (s.mapping === 'hue') {
      // Pool nearby hue bins to avoid a stepped pitch under smooth lighting changes.
      const row = k % height;
      value = Math.sqrt(
        clamp(
          (value * 2 + (row ? source.energy[k - 1] : 0) + (row < height - 1 ? source.energy[k + 1] : 0)) * 0.25,
        ),
      );
    }
    out.energy[k] = (s.invert ? 1 - value : value) ** s.contrast;
  }
  return out;
}
