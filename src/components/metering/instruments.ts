import type { Readings } from '../../lib/metering/analyzer';
import { loudnessReference, type Settings } from '../../lib/metering/settings';
import type { MeterId } from '../../lib/metering/catalog';

export type Brush = CanvasRenderingContext2D;
export type Area = { ctx: Brush; w: number; h: number; mono: boolean; rate: number; settings: Settings };
export const blue = '#002fa7';
export const ink = '#242322';
export const soft = '#55514e';
export const grid = '#d3d0cb';
export const hot = '#c6411f';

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

export function channels(mode: string) {
  return mode === 'ms' ? ['M', 'S'] : ['L', 'R'];
}

export function vuValue(value: number, s: Settings['vu']) {
  return (value ?? -Infinity) - 18 - s.reference;
}

export function rmsValue(value: number, s: Settings['levels']) {
  return value + (s.rmsReference === 'sine' ? 10 * Math.log10(2) : 0);
}

const bars = (truePeak: boolean): MakeInstrument => ({ ctx: c, w, h, mono, settings }, bg) => {
  const { levels, truePeak: tp } = settings;
  const x = w >= 340 ? 35 : 28;
  const unit = w >= 340 ? truePeak ? ' dBTP' : ' dBFS' : '';
  const width = w - x - (unit ? 86 : 58);
  const floor = truePeak ? -60 : levels.floor;
  const pos = (db: number) => x + width * clamp((db - floor) / -floor);
  const y0 = h - 39;
  const height = Math.min(21, Math.max(10, 0.18 * y0));
  const rows = mono ? [y0 / 2] : [y0 / 4, 3 * y0 / 4];
  const names = channels(truePeak ? 'lr' : levels.channels);
  const threshold = truePeak ? tp.threshold : -1;
  const maximum = truePeak && tp.readout === 'max';
  const rmsOnly = !truePeak && levels.display === 'rms';
  rows.forEach((y, i) => {
    label(bg, mono ? 'M' : names[i], x / 2, y, 14, ink, 'center', 700);
    bg.fillStyle = '#e5e3df';
    bg.fillRect(x, y - height / 2, width, height);
    if (truePeak) line(bg, pos(threshold), y - height / 2 - 3, pos(threshold), y + height / 2 + 3, hot);
  });
  line(bg, x, y0, x + width, y0, '#9c9893');
  const step = floor === -90 ? 15 : floor === -36 && width >= 175 ? 6 : 12;
  const ticks: number[] = [];
  for (let db = floor; db < 0; db += step) ticks.push(db);
  if (width >= 236 && step === 12) ticks.push(-18, -6);
  ticks.push(0);
  for (const db of ticks) {
    line(bg, pos(db), y0, pos(db), y0 + 5, '#9c9893');
    label(bg, String(db), pos(db), y0 + 14, width < 200 ? 10 : 11);
  }
  const axis = truePeak ? (maximum ? 'Max' : 'Current') + ' dBTP' :
    (levels.display === 'both' ? '' : rmsOnly ? 'RMS ' : 'Peak ') + 'dBFS';
  label(bg, axis, x + width / 2, h - 9, 11);
  return frame => {
    for (let i = 0; i < rows.length; i++) {
      const y = rows[i];
      const channel = i === 0 ? 'left' : 'right';
      const value = truePeak ? frame?.truePeak?.[channel] : frame?.[channel];
      const rms = !truePeak && frame?.[channel] ? rmsValue(frame[channel].rms, levels) : -Infinity;
      if (value) {
        const end = pos(rmsOnly ? rms : value.peak);
        c.fillStyle = truePeak || levels.display !== 'both' ? blue : '#8b9bea';
        c.fillRect(x, y - height / 2, end - x, height);
        if (!truePeak && levels.display === 'both') {
          c.fillStyle = blue;
          c.fillRect(x, y - height / 2, pos(rms) - x, height);
        }
        if (end > x) line(c, end, y - height / 2, end, y + height / 2, blue, 2);
        if (!rmsOnly && (truePeak || levels.hold !== 0) && value.hold > floor) {
          const peak = pos(value.hold);
          line(c, peak, y - height / 2 - 1, peak, y + height / 2 + 1, value.hold >= threshold ? hot : ink, 2);
        }
      }
      const shown = maximum ? value?.hold : rmsOnly ? rms : value?.peak;
      label(c, number(shown) + unit, w - 11, y, w > 280 ? 13 : 11,
        shown >= (truePeak ? threshold : 0) ? hot : ink, 'right', 700);
    }
  };
};

const vu: MakeInstrument = ({ ctx: c, w, h, mono, settings }, bg) => {
  const count = mono ? 1 : 2;
  const width = (w - 8) / count;
  const r = Math.max(14, Math.min(width * 0.47, h - 50));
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
  }
  const names = mono ? ['Mono'] : channels(settings.vu.channels);
  return frame => {
    for (let i = 0; i < count; i++) {
      const x = center(i);
      const value = vuValue((i ? frame?.right : frame?.left)?.vu, settings.vu);
      const a = angle(value);
      line(c, x, y, x + Math.cos(a) * (r + 4), y + Math.sin(a) * (r + 4), blue, 2);
      dot(c, x, y, 5, blue);
      // The analog scale stops at +3 VU. Keep over-range values legible.
      const text = names[i] + '   ' + (value >= 0.05 ? '+' : '') + number(value) + ' VU';
      label(c, text, x, y + 18, width < 145 ? 11 : 12, value > 3 ? hot : ink, 'center', 700);
    }
  };
};

export function loudnessText(frame: Readings, key: string, options: Settings['loudness']) {
  const value = frame?.loudness?.[key === 'integrated' && options.reference === 'legacy' ? 'ungated' : key];
  const { unit, relative, target } = loudnessReference(options);
  if (!relative) return number(value) + ' ' + unit;
  const amount = value - target;
  return (amount >= 0.05 ? '+' : '') + number(amount) + ' LU';
}

const metrics = (dynamics: boolean): MakeInstrument => ({ ctx: c, w, h, settings }, bg) => {
  const primary = dynamics ? settings.dynamics.primary : settings.loudness.primary;
  const titles = dynamics ? { range: 'Loudness range', crest: 'Crest factor', plr: 'PLR' } :
    { integrated: 'Integrated', momentary: 'Momentary', shortTerm: 'Short-term' };
  const secondary = Object.keys(titles).filter(key => key !== primary);
  const { target, unit, relative } = loudnessReference(settings.loudness);
  const suffix = !dynamics && settings.loudness.reference === 'legacy' ? ' · Ungated' :
    dynamics || target === null ? '' : ' · ' + (relative ? '0 LU = ' : 'Target ') + target + ' ' + unit;
  const big = Math.min(60, w * 0.15, h * 0.33);
  const small = Math.min(21, w * 0.057, h * 0.13);
  label(bg, titles[primary] + suffix, w / 2, h * 0.09, Math.min(13, h * 0.095, w / 18), soft, 'center', 600);
  line(bg, w / 2, h * 0.62, w / 2, h * 0.91);
  secondary.forEach((key, i) => {
    label(bg, titles[key], w * (0.25 + i / 2), h * 0.65, Math.min(14, small * 0.85), ink, 'center', 600);
  });
  return frame => {
    const read = (key: string) => {
      if (!dynamics) return loudnessText(frame, key, settings.loudness);
      const value = frame?.dynamics?.[key];
      return value === undefined ? '—' : number(value) + (key === 'range' ? ' LU' : ' dB');
    };
    label(c, read(primary), w / 2, h * 0.35, big, blue, 'center', 800);
    label(c, read(secondary[0]), w * 0.25, h * 0.83, small, blue, 'center', 700);
    label(c, read(secondary[1]), w * 0.75, h * 0.83, small, blue, 'center', 700);
  };
};

const scale = (balance: boolean): MakeInstrument => ({ ctx: c, w, h, settings }, bg) => {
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
    const text = value === undefined ? '—' : balance ? balanceText(value, settings.balance.readout) : (value > 0 ? '+' : '') + value.toFixed(2);
    label(c, text, w / 2, h * 0.31, Math.min(60, balance && settings.balance.readout === 'db' ? w * 0.14 : w * 0.18, h * 0.42), blue, 'center', 800);
    if (value !== undefined) dot(c, w / 2 + value * (w / 2 - x), y, 6, !balance && value < 0 ? hot : blue);
  };
};

const stereoImage: MakeInstrument = ({ ctx: c, w, h, settings }, bg) => {
  const { mode, gain, trace } = settings.image;
  const polar = mode === 'polar', xy = mode === 'xy';
  const r = Math.min(w / 2 - 32, polar ? h - 34 : h / 2 - 10);
  const x = w / 2, y = polar ? (h + r + 12) / 2 : h / 2 - 2;
  const bins = polar ? new Float32Array(73) : undefined;
  if (xy) {
    bg.strokeStyle = grid;
    bg.strokeRect(x - r, y - r, 2 * r, 2 * r);
    line(bg, x - r, y, x + r, y, '#b7b3ae');
    line(bg, x, y - r, x, y + r, '#b7b3ae');
    line(bg, x - r, y + r, x + r, y - r);
    line(bg, x - r, y - r, x + r, y + r);
    label(bg, 'L', x + r + 14, y, 12, ink, 'center', 700);
    label(bg, 'R', x - 10, y - r + 10, 12, ink, 'center', 700);
  } else {
    for (let i = 1; i <= 3; i++) {
      bg.beginPath();
      bg.arc(x, y, r * i / 3, polar ? Math.PI : 0, Math.PI * 2);
      bg.strokeStyle = i === 3 ? '#a09c97' : grid;
      bg.stroke();
    }
    for (let i = 0; i < 4; i++) {
      const dx = r * Math.cos(i * Math.PI / 4), dy = r * Math.sin(i * Math.PI / 4);
      line(bg, x - dx, y - dy, polar && i ? x : x + dx, polar ? y : y + dy, i % 2 ? grid : '#b7b3ae');
    }
    if (polar) label(bg, 'C', x, y - r - 11, 12, ink, 'center', 700);
    const offset = polar ? (r + 16) * Math.SQRT1_2 : r + 16;
    label(bg, 'L', x - offset, polar ? y - offset : y, 13, ink, 'center', 700);
    label(bg, 'R', x + offset, polar ? y - offset : y, 13, ink, 'center', 700);
  }

  return frame => {
    if (!frame?.scope) return;
    const p = frame.scope;
    let max = 0.001;
    if (gain === 'auto') {
      for (let i = 0; i < p.length; i += 2) {
        const a = p[i], b = p[i + 1];
        max = Math.max(max, xy ? (Math.abs(a) + Math.abs(b)) ** 2 : a * a + b * b);
      }
    }
    const scale = r * (gain === 'auto' ? 0.95 / Math.sqrt(max) : 10 ** (Number(gain) / 20));
    if (polar) {
      bins.fill(0);
      for (let i = 0; i < p.length; i += 2) {
        const a = p[i], b = p[i + 1];
        const angle = Math.atan2(b < 0 ? -a : a, Math.abs(b));
        const k = Math.round((angle / Math.PI + 0.5) * (bins.length - 1));
        bins[k] = Math.max(bins[k], Math.min(r, Math.sqrt(a * a + b * b) * scale));
      }
      c.beginPath();
      c.moveTo(x, y);
      for (let i = 0; i < bins.length; i++) {
        const theta = Math.PI * i / (bins.length - 1);
        c.lineTo(x - bins[i] * Math.cos(theta), y - bins[i] * Math.sin(theta));
      }
      c.closePath();
      c.fillStyle = '#315bda50';
      c.fill();
      c.lineWidth = 1.6;
      c.strokeStyle = blue;
      c.stroke();
      return;
    }
    c.save();
    c.beginPath();
    if (xy) c.rect(x - r, y - r, 2 * r, 2 * r);
    else c.arc(x, y, r, 0, 2 * Math.PI);
    c.clip();
    c.fillStyle = '#002fa7af';
    c.beginPath();
    for (let i = 0; i < p.length; i += 2) {
      const px = x + (xy ? p[i + 1] - p[i] : p[i]) * scale;
      const py = y - (xy ? p[i + 1] + p[i] : p[i + 1]) * scale;
      if (trace !== 'dots') c.lineTo(px, py);
      if (trace !== 'line') c.fillRect(px - 0.8, py - 0.8, 1.6, 1.6);
    }
    if (trace !== 'dots') {
      c.lineWidth = trace === 'line' ? 1 : 0.65;
      c.strokeStyle = trace === 'line' ? '#002fa78a' : '#002fa729';
      c.stroke();
    }
    c.restore();
  };
};

export function balanceText(value: number, mode: Settings['balance']['readout'] = 'percent') {
  const direction = value < 0 ? 'L' : 'R';
  const pct = Math.round(Math.abs(value) * 100);
  if (mode === 'db') {
    const ratio = Math.abs(value);
    if (ratio >= 1) return '∞ dB ' + direction;
    const dB = 10 * Math.log10((1 + ratio) / (1 - ratio));
    return dB < 0.05 ? '0.0 dB' : number(dB) + ' dB ' + direction;
  }
  return pct ? pct + '% ' + direction : 'Center';
}

export const instruments: Partial<Record<MeterId, MakeInstrument>> = {
  levels: bars(false), vu, loudness: metrics(false), correlation: scale(false), image: stereoImage,
  truePeak: bars(true), dynamics: metrics(true), balance: scale(true),
};
