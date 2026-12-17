import type { Readings } from '../../lib/metering/analyzer';
import type { MeterId } from '../../lib/metering/catalog';

export type Brush = CanvasRenderingContext2D;
export type Area = { ctx: Brush; w: number; h: number; mono: boolean; rate: number };
export const blue = '#002fa7';
export const ink = '#242322';
export const soft = '#55514e';
export const grid = '#d3d0cb';
const hot = '#c6411f';

export function line(c: Brush, x: number, y: number, x2: number, y2: number, color = grid, width = 1) {
  c.beginPath();
  c.moveTo(x, y);
  c.lineTo(x2, y2);
  c.strokeStyle = color;
  c.lineWidth = width;
  c.stroke();
}

export function label(c: Brush, value: string, x: number, y: number, size = 11, color = soft,
  align: CanvasTextAlign = 'center', weight = 500) {
  c.font = `${weight} ${size}px ${weight >= 600 ? 'Manrope, Arial, sans-serif' : 'ui-monospace, Menlo, monospace'}`;
  c.fillStyle = color;
  c.textAlign = align;
  c.textBaseline = 'middle';
  c.fillText(value, x, y);
}

function dot(c: Brush, x: number, y: number, r: number, color: string) {
  c.beginPath();
  c.arc(x, y, r, 0, Math.PI * 2);
  c.fillStyle = color;
  c.fill();
}

function clamp(x: number) {
  return Math.max(0, Math.min(1, x));
}

const number = (value?: number) => Number.isFinite(value) ? (Math.abs(value) < 0.05 ? 0 : value).toFixed(1) : '−∞';

// Draw scales once into the background and retain only the moving parts.
type MakeInstrument = (area: Area, background: Brush) => (frame: Readings | null) => void;

const bars = (truePeak: boolean): MakeInstrument => ({ ctx: c, w, h, mono }, bg) => {
  const x = w >= 340 ? 35 : 28;
  const unit = w >= 340 ? truePeak ? ' dBTP' : ' dBFS' : '';
  const width = w - x - (unit ? 86 : 58);
  const pos = (db: number) => x + width * clamp((db + 60) / 60);
  const y0 = h - 39;
  const height = Math.min(21, Math.max(10, 0.18 * y0));
  const rows = mono ? [y0 / 2] : [y0 / 4, 3 * y0 / 4];
  rows.forEach((y, i) => {
    label(bg, mono ? 'M' : i ? 'R' : 'L', x / 2, y, 14, ink, 'center', 700);
    bg.fillStyle = '#e5e3df';
    bg.fillRect(x, y - height / 2, width, height);
  });
  line(bg, x, y0, x + width, y0, '#9c9893');
  for (const db of width >= 236 ? [-60, -48, -36, -24, -18, -12, -6, 0] : [-60, -48, -36, -24, -12, 0]) {
    line(bg, pos(db), y0, pos(db), y0 + 5, '#9c9893');
    label(bg, String(db), pos(db), y0 + 14, width < 200 ? 10 : 11);
  }
  label(bg, truePeak ? 'Max dBTP' : 'dBFS', x + width / 2, h - 9, 11);
  return frame => {
    for (let i = 0; i < rows.length; i++) {
      const y = rows[i];
      const channel = i === 0 ? 'left' : 'right';
      const value: { peak: number; hold: number; rms?: number } = truePeak ? frame?.truePeak?.[channel] : frame?.[channel];
      if (value) {
        const end = pos(value.peak);
        c.fillStyle = truePeak ? blue : '#8b9bea';
        c.fillRect(x, y - height / 2, end - x, height);
        c.fillStyle = blue;
        if (value.rms !== undefined) c.fillRect(x, y - height / 2, Math.min(end, pos(value.rms)) - x, height);
        if (end > x) line(c, end, y - height / 2, end, y + height / 2, blue, 2);
        if (value.hold > -60) {
          const peak = pos(value.hold);
          line(c, peak, y - height / 2 - 1, peak, y + height / 2 + 1, value.hold >= -1 ? hot : ink, 2);
        }
      }
      label(c, number(truePeak ? value?.hold : value?.peak) + unit, w - 11, y,
        w > 280 ? 13 : 11, value?.hold >= 0 ? hot : ink, 'right', 700);
    }
  };
};

const vu: MakeInstrument = ({ ctx: c, w, h, mono }, bg) => {
  const count = mono ? 1 : 2;
  const width = (w - 8) / count;
  const r = Math.min(width * 0.47, h - 50);
  const angle = (v: number) => -Math.PI / 2 + (clamp(10 ** ((v - 3) / 20)) - 0.5) * 1.69;
  const marked = r >= 118 ? [-20, -10, -7, -5, -3, -1, 0, 1, 3] :
    r >= 78 ? [-20, -10, -5, -3, 0, 1, 3] : [-20, -10, -5, 0, 3];
  const y = (h + r) / 2 - 2;
  const center = (i: number) => 4 + width * (i + 0.5);
  for (let i = 0; i < count; i++) {
    const x = center(i);
    const px = (v: number, d: number) => x + Math.cos(angle(v)) * d;
    const py = (v: number, d: number) => y + Math.sin(angle(v)) * d;
    const arc = (a: number, b: number, color: string, size: number) => {
      bg.beginPath();
      bg.strokeStyle = color;
      bg.lineWidth = size;
      bg.arc(x, y, r, angle(a), angle(b));
      bg.stroke();
    };
    arc(-Infinity, 0, ink, 1.4);
    arc(0, 3, hot, 3.4);
    for (const v of [-20, -10, -7, -5, -3, -2, -1, 0, 1, 2, 3]) {
      const len = marked.includes(v) ? 7 : 4;
      line(bg, px(v, r), py(v, r), px(v, r + len), py(v, r + len), v > 0 ? hot : ink, 1.3);
      if (marked.includes(v)) {
        label(bg, v > 0 ? '+' + v : String(v), px(v, r + 15), py(v, r + 15), r < 70 ? 10 : 11, ink);
      }
    }
    label(bg, 'VU', x, y - r * 0.61, r < 70 ? 12 : 15, ink, 'center', 600);
    label(bg, mono ? 'Mono' : i ? 'R' : 'L', x, y + 18, 12, ink, 'center', 700);
  }
  return frame => {
    for (let i = 0; i < count; i++) {
      const x = center(i);
      const a = angle((i ? frame?.right : frame?.left)?.vu ?? -Infinity);
      line(c, x, y, x + Math.cos(a) * (r + 4), y + Math.sin(a) * (r + 4), blue, 2);
      dot(c, x, y, 5, blue);
    }
  };
};

const metrics = (dynamics: boolean): MakeInstrument => ({ ctx: c, w, h }, bg) => {
  const big = Math.min(60, w * 0.15, h * 0.33);
  const small = Math.min(21, w * 0.057, h * 0.13);
  label(bg, dynamics ? 'Loudness range' : 'Integrated', w / 2, h * 0.09, Math.min(13, h * 0.095), soft, 'center', 600);
  line(bg, w / 2, h * 0.62, w / 2, h * 0.91);
  label(bg, dynamics ? 'Crest factor' : 'Momentary', w * 0.25, h * 0.65, Math.min(14, small * 0.85), ink, 'center', 600);
  label(bg, dynamics ? 'PLR' : 'Short-term', w * 0.75, h * 0.65, Math.min(14, small * 0.85), ink, 'center', 600);
  return frame => {
    const data = frame?.loudness;
    const value = frame?.dynamics;
    const amount = (n?: number) => n === undefined ? '—' : number(n);
    label(c, dynamics ? amount(value?.range) + ' LU' : number(data?.integrated) + ' LUFS',
      w / 2, h * 0.35, big, blue, 'center', 800);
    label(c, dynamics ? amount(value?.crest) + ' dB' : number(data?.momentary) + ' LUFS',
      w * 0.25, h * 0.83, small, blue, 'center', 700);
    label(c, dynamics ? amount(value?.plr) + ' dB' : number(data?.shortTerm) + ' LUFS',
      w * 0.75, h * 0.83, small, blue, 'center', 700);
  };
};

const scale = (balance: boolean): MakeInstrument => ({ ctx: c, w, h }, bg) => {
  const x = w * 0.1;
  const y = h * 0.68;
  line(bg, x, y, w - x, y, '#8c8884', 1.5);
  for (const v of [-1, 0, 1]) {
    const px = w / 2 + v * (w / 2 - x);
    line(bg, px, y - 6, px, y + 6, ink);
    label(bg, balance ? ['L', 'C', 'R'][v + 1] : v === 1 ? '+1.0' : v.toFixed(1), px, y + 20, 11);
  }
  return frame => {
    const value = balance ? frame?.balance : frame?.correlation;
    const text = value === undefined ? '—' : balance ? balanceText(value) : (value > 0 ? '+' : '') + value.toFixed(2);
    label(c, text, w / 2, h * 0.31, Math.min(60, w * 0.18, h * 0.42), blue, 'center', 800);
    if (value !== undefined) dot(c, w / 2 + value * (w / 2 - x), y, 6, !balance && value < 0 ? hot : blue);
  };
};

const stereoImage: MakeInstrument = ({ ctx: c, w, h }, bg) => {
  const x = w / 2, y = h / 2 - 2;
  const r = Math.min(w / 2 - 36, h / 2 - 10);
  for (let i = 1; i <= 3; i++) {
    bg.beginPath();
    bg.arc(x, y, r * i / 3, 0, Math.PI * 2);
    bg.strokeStyle = i === 3 ? '#a09c97' : grid;
    bg.stroke();
  }
  for (let i = 0; i < 4; i++) {
    const dx = r * Math.cos(i * Math.PI / 4), dy = r * Math.sin(i * Math.PI / 4);
    line(bg, x - dx, y - dy, x + dx, y + dy, i % 2 ? grid : '#b7b3ae');
  }
  label(bg, 'L', x - r - 16, y, 13, ink, 'center', 700);
  label(bg, 'R', x + r + 16, y, 13, ink, 'center', 700);
  return frame => {
    if (!frame?.scope) return;
    const p = frame.scope;
    let max = 0.001;
    for (let i = 0; i < p.length; i += 2) max = Math.max(max, p[i] ** 2 + p[i + 1] ** 2);
    const scale = r * 0.95 / Math.sqrt(max);
    c.fillStyle = '#002fa7af';
    c.beginPath();
    for (let i = 0; i < p.length; i += 2) {
      const px = x + p[i] * scale, py = y - p[i + 1] * scale;
      c.lineTo(px, py);
      c.fillRect(px, py, 1.6, 1.6);
    }
    c.lineWidth = 0.65;
    c.strokeStyle = '#002fa729';
    c.stroke();
  };
};

export function balanceText(value: number) {
  const pct = Math.round(Math.abs(value) * 100);
  return pct ? pct + '% ' + (value < 0 ? 'L' : 'R') : 'Center';
}

export const instruments: Partial<Record<MeterId, MakeInstrument>> = {
  levels: bars(false), vu, loudness: metrics(false), correlation: scale(false), image: stereoImage,
  truePeak: bars(true), dynamics: metrics(true), balance: scale(true),
};
