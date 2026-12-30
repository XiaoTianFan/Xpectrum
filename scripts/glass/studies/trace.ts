import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Read the drawing's original pixels, before sound synthesis. The blue
// ripples and amber outline are different instruments this time round.
const png = fileURLToPath(new URL('../../../public/demo/Meniscus.png', import.meta.url));
const W = 960,
  H = 480;
const rgba = execFileSync('ffmpeg', ['-v', 'error', '-i', png, '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'], {
  maxBuffer: W * H * 5,
});
if (rgba.length !== W * H * 4) throw Error('Expected the original Meniscus drawing');
function trace(warm: boolean) {
  const path: { x: number; top: number; bottom: number }[] = [];
  for (let x = 0; x < W; x++) {
    let top = H,
      bottom = -1;
    for (let y = 0; y < H; y++) {
      const i = (W * y + x) * 4,
        red = rgba[i],
        blue = rgba[i + 2];
      if (((warm ? red - blue : blue - red) * rgba[i + 3]) / 255 < 64) continue;
      if (top > y) top = y;
      bottom = y;
    }
    if (bottom > 0) path.push({ x, top, bottom });
  }
  return path;
}
export const drop = trace(true);
export const ripples = trace(false);

// Small white circles above the waterline become separate attacks.

// Score a ring against its darker centre. Non-maximum suppression
// keeps a circle crossing a staff line from firing two or three notes.
function flecks() {
  const white = new Float32Array(W * H);
  for (let k = 0; k < W * H; k++) {
    const r = rgba[k * 4],
      b = rgba[k * 4 + 2];
    white[k] = (Math.max(0, Math.min(r, b) - Math.abs(r - b)) * rgba[k * 4 + 3]) / 255;
  }
  const ring = Array.from({ length: 20 }, (_, k) => {
    const angle = (2 * Math.PI * k) / 20;
    return Math.round(4 * Math.sin(angle)) * W + Math.round(4 * Math.cos(angle));
  });
  const hits: { x: number; y: number; strength: number }[] = [];
  for (let y = 8; y < 310; y++)
    for (let x = 8; x < W - 8; x++) {
      const i = y * W + x;
      if (white[i + 4] < 60 || white[i - 4] < 60) continue;
      let sum = 0;
      for (const step of ring) sum += white[i + step];
      const strength = sum / ring.length - white[i] * 0.87;
      if (strength > 66) hits.push({ x, y, strength });
    }
  const points: typeof hits = [];
  for (const hit of hits.sort((a, b) => b.strength - a.strength)) {
    if (!points.some((p) => Math.hypot(hit.x - p.x, hit.y - p.y) < 12)) points.push(hit);
  }
  return points.sort((a, b) => a.x - b.x);
}
export const specks = flecks();
