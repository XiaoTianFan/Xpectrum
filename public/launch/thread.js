// The same tape runs through the six chapters. Each exposed edge is a cubic
// spline. Interpolating across the two edges produces a twisted ruled surface.
export const clamp = (x) => Math.min(1, Math.max(0, x));
export const mix = (a, b, t) => a + (b - a) * t;
export function ease(x, a = 0, b = 1) {
  const t = clamp((x - a) / (b - a));
  return t * t * (3 - 2 * t);
}

export function fit(canvas, w = canvas.clientWidth, h = canvas.clientHeight) {
  // Bound fill cost on Retina displays while keeping small readouts sharp.
  const k = Math.min(window.devicePixelRatio || 1, 2.25, Math.sqrt(4_200_000 / (w * h)));
  const x = Math.max(1, Math.round(w * k)),
    y = Math.max(1, Math.round(h * k));
  if (canvas.width !== x || canvas.height !== y) {
    canvas.width = x;
    canvas.height = y;
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(x / w, 0, 0, y / h, 0, 0);
  return { ctx, w, h };
}

const { sin, cos, PI } = Math;
const blue = '#002fa7';
const orange = '#ff5023';
const tapes = [
  [
    [322, 519, 360, 455, 420, 387, 477, 334, 522, 292, 541, 244, 573, 190, 640, 73, 719, 38, 840, 30],
    [394, 541, 429, 464, 523, 410, 591, 360, 633, 329, 603, 314, 626, 276, 662, 218, 742, 183, 844, 160],
  ],
  [
    [
      245, 530, 280, 432, 356, 317, 447, 344, 520, 364, 606, 416, 626, 295, 646, 187, 389, 174, 396, 100, 402, 41,
      535, 66, 532, 193, 531, 278, 486, 280, 634, 348, 710, 383, 729, 408, 696, 499,
    ],
    [
      390, 540, 444, 424, 505, 431, 591, 365, 647, 320, 522, 295, 521, 237, 521, 178, 442, 152, 463, 99, 484, 42,
      616, 88, 575, 177, 529, 321, 608, 245, 697, 298, 831, 375, 859, 393, 765, 530,
    ],
  ],
];

function ball(ctx, x, y, r, rings, t) {
  if (r < 0.3) return;
  if (rings > 0) {
    ctx.save();
    ctx.strokeStyle = orange;
    for (let i = 0; i < 3; i++) {
      const f = (t * 0.37 + i / 3) % 1;

      ctx.globalAlpha = rings * Math.min(1, 9 * f) * (1 - f);
      ctx.lineWidth = Math.max(1, r * 0.071 * (1 - f));
      ctx.beginPath();
      ctx.arc(x, y, r * (1.08 + 2.8 * f), 0, 2 * PI);
      ctx.stroke();
    }
    ctx.restore();
  }
  const fill = ctx.createRadialGradient(x - r * 0.36, y - r * 0.5, r * 0.04, x, y, r * 1.24);
  fill.addColorStop(0, '#ff9a64');
  fill.addColorStop(0.5, orange);
  fill.addColorStop(0.91, '#ae2501');
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, PI * 2);
  ctx.fill();
}

function opening({ ctx, w, h }, g, a, t, px, py) {
  const narrow = g.portrait;
  const top = narrow ? g.heroBottom + Math.min(h * 0.055, w * 0.079) : 0;
  const sx = narrow ? w / 424 : w / 780;
  const sy = Math.max(0.01, (h - top) / 407);
  const ox = narrow ? -364 : 0;
  const x0 = (623 + ox) * sx;
  const y0 = top + sy * (216 + sin(t * 0.78) * 6);
  const fold = ease(a, 0.03, 0.96);
  const reach = sin(fold * PI);
  const focus = g.band;
  const size = Math.min(sx, sy);
  const steps = narrow ? 32 : 41;
  const phase = t * 0.68;
  const controls = new Float32Array(38);
  const under = ctx.createLinearGradient(0, top + 271 * sy, 0, top + 325 * sy);
  under.addColorStop(0, '#003ac3');
  under.addColorStop(1, 'rgba(0,58,195,' + fold + ')');
  for (let surface = 0; surface < 2; surface++) {
    const [left, right] = tapes[surface];
    const d = surface ? 1 : -1;
    for (let j = 0; j <= steps; j++) {
      const u = j / steps,
        v = u * 2 - 1;
      // Curvature in depth makes the ribbons roll about their long axes.
      for (let i = 0; i < left.length; i += 2) {
        const f = i / (left.length - 2);
        const theta = f * 4.2 + phase + surface * 2.3;
        const twist = sin(theta * 0.95 + v * 0.67);
        const z = v * 42 * sin(theta * 0.7 + 0.8) + 14 * twist + px * 14;
        const scale = 1500 / (1500 + z);
        let x = mix(left[i], right[i], u) + sin(theta) * 8 + px * (9 + 12 * f) * d;
        let y = mix(left[i + 1], right[i + 1], u) + twist * 8 + py * 8 * d;
        x = x0 + (x - 623) * sx * scale;
        y = y0 + (y - 262) * sy * scale;
        const phase2 = t + f * 10 + u + surface;
        const sweep = h * 0.29 * reach * (0.55 + v * 0.45) * sin(phase2);
        controls[i] = mix(x, mix(focus.x - 20, focus.x + focus.w + 20, f), fold);
        controls[i + 1] = mix(y, focus.y + (v * focus.h) / 2, fold) + sweep;
      }
      ctx.lineWidth = Math.max(0.68, size * (0.9 + 0.15 * sin(u * PI)));
      ctx.strokeStyle = surface === 0 ? under : blue;
      ctx.globalAlpha = (0.89 - 0.12 * u) * (1 - ease(a, 0.63, 0.99));
      ctx.beginPath();
      ctx.moveTo(controls[0], controls[1]);
      for (let i = 2; i < left.length; i += 6)
        ctx.bezierCurveTo(
          controls[i],
          controls[i + 1],
          controls[i + 2],
          controls[i + 3],
          controls[i + 4],
          controls[i + 5],
        );
      ctx.stroke();
    }
  }
  ctx.globalAlpha = 1;
  for (const [x, y, r] of [
    [437, 115, 3.7],
    [489, 174, 4.8],
    [709, 124, 2.4],
    [444, 342, 3.5],
    [355, 403, 2.9],
    [714, 335, 2.4],
  ]) {
    const u = t * 0.52 + x * 0.32;
    ball(
      ctx,
      (x + ox + sin(u) * 8 + px * 11) * sx,
      top + (y - 46 + cos(u * 0.6) * 9 + py * 9) * sy,
      r * size * (1 - ease(a, 0.08, 0.58)),
      0,
      t,
    );
  }
  ball(
    ctx,
    mix(x0 + px * 32 * sx, focus.head, fold),
    mix(y0 + py * 31 * sy, focus.y, fold) - reach * h * 0.18,
    mix(19.4 * size, 4 * size, fold),
    1 - ease(a, 0.5, 0.94),
    t + 0.41,
  );
}

// Split the selected strip into the four destination lanes. The time axis
// is shared, so the orange head is always attached to the travelling traces.
function separate({ ctx, w, h }, g, p, t) {
  const { band: b, tracks: r } = g;
  const left = mix(b.x, r.x, p),
    width = mix(b.w, r.w, p);
  const energy = sin(p * PI);
  const strength = ease(p, 0, 0.28) * (1 - ease(p, 0.68, 1));
  const head = mix(b.head, r.head, p);
  const centre = mix(b.y, r.y + r.h / 2, p);
  for (let i = 0; i < 4; i++) {
    const y = mix(b.y, r.y + (r.h * (i + 0.5)) / 4, p);
    const height = energy * r.h * 0.105;
    ctx.lineWidth = Math.max(0.7, h * 0.0018);
    ctx.strokeStyle = ['#003bb8', '#ee431b', '#8036cf', '#007370'][i];
    ctx.globalAlpha = strength * 0.76;
    for (let row = 0; row < 9; row++) {
      ctx.beginPath();
      for (let n = 0; n <= 280; n++) {
        const x = n / 280;
        const phase = x * PI * 2;
        const v = (row - 4) / 4;
        const s = phase * (2 + i) + v + t * 0.7;
        const m = sin(s * 1.55 + row * 0.1) * 0.6 + sin(s * 0.5) * 0.4;
        const wave = height * (m * sin(phase * (8 + i * 4) + t * 2) + v * 0.3);
        ctx.lineTo(left + width * x, y + wave);
      }
      ctx.stroke();
    }
  }
  ctx.globalAlpha = strength;
  ctx.strokeStyle = orange;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(head, centre - (r.h / 2) * p);
  ctx.lineTo(head, centre + (r.h / 2) * p);
  ctx.stroke();
  ball(ctx, head, centre, energy * Math.min(w, h) * 0.023, strength, t);
  ctx.globalAlpha = 1;
}

function mixing({ ctx, w, h }, g, p, t) {
  const mobile = g.portrait;
  if (mobile) return;
  const alpha = ease(p, 1.54, 2) * (1 - ease(p, 2.2, 2.62));
  if (alpha <= 0) return;
  const shift = ease(p, 2, 2.64);
  ctx.lineWidth = Math.max(0.75, w * 0.0012);
  ctx.globalAlpha = 0.94 * alpha;
  ctx.strokeStyle = blue;
  for (let i = 0; i <= 28; i++) {
    const q = i / 28;
    ctx.beginPath();
    ctx.moveTo(w * (0.58 + q * 0.11), h * 1.04);
    const y = h * (0.2 + 0.22 * q + shift * 0.43);
    const bend = 0.85 + 0.075 * sin(t * 0.59 + q);
    ctx.bezierCurveTo(
      w * (0.65 + q * 0.12),
      h * (0.85 - 0.25 * shift),
      w * bend,
      h * (0.89 - 0.18 * q),
      w * 0.903,
      h * 0.786,
    );
    ctx.bezierCurveTo(w * (1.02 - q * 0.23), h * (0.73 + 0.14 * q), w * 0.93, y, w * 1.07, y);
    ctx.stroke();
  }
  ball(
    ctx,
    w * (0.9 + 0.022 * sin(t * 0.7)),
    h * (0.805 + 0.029 * cos(t * 0.6)),
    Math.min(h * 0.045, w * 0.022) * alpha,
    0,
    t,
  );
  ctx.globalAlpha = 1;
}

function bridge({ ctx, w, h }, g, p, t, signal) {
  const up = ease(p, 3.35, 4);
  const out = ease(p, 4, 4.76);
  const fade = up * (1 - ease(p, 4.39, 4.89));
  const r = g.request,
    s = g.review;
  const vertical = g.portrait;
  const aX = vertical ? r.x + r.w / 2 : r.x + r.w;
  const aY = vertical ? r.y + r.h : r.y + r.h / 2;
  const bX = vertical ? s.x + s.w / 2 : s.x;
  const bY = vertical ? s.y : s.y + s.h / 2;
  const midX = (aX + bX) / 2,
    midY = (aY + bY) / 2;
  const y = midY + sin(t * 0.95) * h * 0.018;
  const span = vertical ? Math.min(w * 0.18, h * 0.082) : Math.min(w * 0.065, h * 0.13);
  const lead = clamp(signal);
  const pulse = sin(PI * lead);
  const amp = up * span * (1 + out * 3.65 + pulse * 0.28);
  ctx.lineWidth = Math.max(0.7, Math.min(w, h) * 0.00155);
  ctx.strokeStyle = blue;
  ctx.globalAlpha = fade;
  const spread = out * (vertical ? h : w) * 0.6;
  for (let i = 0; i < 19; i++) {
    const q = i / 9 - 1;
    const a = sin(q * 0.8 + t * 0.62);
    const b = sin(q * 0.75 - t * 0.85);
    ctx.beginPath();
    if (!vertical) {
      ctx.moveTo(aX - spread, aY + amp * q * 0.56);
      ctx.bezierCurveTo(
        aX + (midX - aX) * 0.3 - spread * 0.6,
        aY + amp * (q * 0.9 + a * 0.4),
        midX - (midX - aX) * 0.45,
        y - amp * q * 0.05,
        midX,
        y + q * amp * 0.033,
      );
      ctx.bezierCurveTo(
        midX + (bX - midX) * 0.3,
        y + amp * q * 0.08,
        bX - (bX - midX) * 0.5 + spread * 0.6,
        bY - amp * (q * 1.34 + b * 0.45),
        bX + spread,
        bY - amp * q * 0.82,
      );
    } else {
      ctx.moveTo(aX + amp * q, aY - spread);
      ctx.bezierCurveTo(
        aX + amp * (q * 0.57 + a * 0.26),
        midY + spread * 0.03,
        bX - amp * (q * 0.57 + b * 0.24),
        midY - spread * 0.03,
        bX - amp * q,
        bY + spread,
      );
    }
    ctx.stroke();
  }
  const u = signal > 0 && signal < 1 ? ease(signal) : 0.5;
  const { screen } = g;
  // Land on the orange pulse woven into the selected poster. The film
  // can keep its old aspect ratio through a rotation during playback.
  const tall = screen.h > screen.w;
  const x = mix(mix(aX, bX, u), screen.x + screen.w * (tall ? 0.767 : 0.907), out);
  const beadY = mix(vertical ? mix(aY, bY, u) : y, screen.y + screen.h * (tall ? 0.258 : 0.82), out);
  ball(ctx, x, beadY, Math.max(7, Math.min(w, h) * 0.021) * fade * (1 + pulse * 0.45 + out * 2), fade * pulse, t);
  ctx.globalAlpha = 1;
}

export function thread(surface, geometry, p, t, px = 0, py = 0, signal = 0) {
  const { ctx, w, h } = surface;
  ctx.clearRect(0, 0, w, h);
  if (p < 1) opening(surface, geometry, p, t, px, py);
  if (p > 1 && p < 2) separate(surface, geometry, p - 1, t);
  if (p > 1.54 && p < 2.62) mixing(surface, geometry, p, t);
  if (p > 2.15 && p < 3.87) orbit(surface, geometry, p, t);
  if (p > 3.35 && p < 4.89) bridge(surface, geometry, p, t, signal);
}

// During the circular wipe, keep the stereo graticule visible as it closes
// around the pulse. Its tilted rings flatten into the agent connection.
function orbit({ ctx, w, h }, g, p, t) {
  const toAgent = p > 3;
  const a = toAgent ? ease(p, 3.03, 3.87) : 1 - ease(p, 2.15, 2.9);
  const intensity = sin(a * PI);
  if (intensity < 0.01) return;
  const { scope, request, review } = g;
  const u = toAgent ? ease(a, 0.21, 0.87) : a;
  const dstX = toAgent ? (g.portrait ? w * 0.5 : (request.x + request.w + review.x) / 2) : w * 0.91;
  const dstY = toAgent
    ? g.portrait
      ? (request.y + request.h + review.y) / 2
      : request.y + request.h * 0.5
    : h * 0.81;
  const cx = mix(scope.x + scope.w / 2, dstX, u);
  const cy = mix(scope.y + scope.h / 2, dstY, u);
  const r = scope.w * 0.427 * (1 - a);
  const under = p > 3.46 ? ease(p, 3.46, 3.77) : 0;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate((toAgent ? -1 : 1) * (a * 2.66 + sin(t * 0.62) * 0.16));
  ctx.globalAlpha = clamp(intensity * 1.6);
  ctx.lineWidth = Math.max(0.88, w * 0.00085);
  for (let i = 0; i < 28; i++) {
    const f = i / 27;
    const theta = t * 0.48 + f * 1.4;
    const scale = 0.09 + 0.91 * (1 - f);
    ctx.beginPath();
    ctx.strokeStyle = 'rgba(255,255,255,' + (0.35 + f * 0.42) * (1 - under) + ')';
    ctx.ellipse(
      0,
      0,
      Math.max(0.1, r * (1 + 0.14 * cos(theta))),
      r * scale,
      intensity * (2.83 * f + 0.2 * sin(theta)),
      0,
      2 * PI,
    );
    ctx.stroke();
  }
  const bead = r * 0.79;
  ball(ctx, bead * cos(0.8 + a * 5), bead * sin(0.8 + a * 5), Math.max(6, scope.w * 0.026), intensity, t);
  ctx.restore();
}
