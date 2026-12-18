import type { Readings } from '../../lib/metering/analyzer';
import { loudnessReference, type Settings } from '../../lib/metering/settings';
import type { MeterId } from '../../lib/metering/catalog';

export type Brush = CanvasRenderingContext2D;
export type Area = { ctx: Brush; w: number; h: number; mono: boolean; rate: number; settings: Settings; comparing?: boolean };
export const blue = '#002fa7';
export const ink = '#242322';
export const soft = '#55514e';
export const grid = '#d3d0cb';
export const hot = '#c6411f';
export const sessionColor = '#087861';
export const portrait = (w: number, h: number) => h + 32 > w;

export function line(c: Brush, x: number, y: number, x2: number, y2: number, color = grid, width = 1) {
  c.beginPath();
  c.moveTo(x, y);
  c.lineTo(x2, y2);
  c.strokeStyle = color;
  c.lineWidth = width;
  c.stroke();
}

export function label(c: Brush, value: string, x: number, y: number, size = 11, color = soft,
  align: CanvasTextAlign = 'center', weight = 500, maxWidth?: number) {
  c.font = `${weight} ${size}px ${weight >= 600 ? 'Manrope, Arial, sans-serif' : 'ui-monospace, Menlo, monospace'}`;
  c.fillStyle = color;
  c.textAlign = align;
  c.textBaseline = 'middle';
  if (maxWidth === undefined) c.fillText(value, x, y);
  else c.fillText(value, x, y, maxWidth);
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

function marker(c: Brush, x: number, y: number, color = sessionColor) {
  c.save();
  c.translate(x, y);
  c.rotate(Math.PI / 4);
  c.fillStyle = color;
  c.fillRect(-4, -4, 8, 8);
  c.strokeStyle = 'white';
  c.lineWidth = 1;
  c.strokeRect(-4, -4, 8, 8);
  c.restore();
}

const verticalBars = (truePeak: boolean): MakeInstrument => ({ ctx: c, w, h, mono, settings, comparing }, bg) => {
  const { levels, truePeak: tp } = settings;
  const floor = truePeak ? -60 : levels.floor;
  const threshold = truePeak ? tp.threshold : -1;
  const max = truePeak && tp.readout === 'max';
  const rmsOnly = !truePeak && levels.display === 'rms';
  const unit = truePeak ? (max ? 'Max' : 'Current') + ' dBTP' : (rmsOnly ? 'RMS ' : '') + 'dBFS';
  const top = comparing ? Math.min(96, h * .28) : 37;
  const bottom = h - 40;
  const y = (db: number) => bottom - clamp((db - floor) / -floor) * (bottom - top);
  const names = mono ? ['Mono'] : channels(truePeak ? 'lr' : levels.channels);
  const center = (i: number) => mono ? w / 2 : w * (.27 + .46 * i);
  const width = Math.min(58, w * .19);
  for (let db = 0; db >= floor; db -= floor === -90 ? 15 : bottom - top >= 300 || floor === -36 ? 6 : 12) {
    line(bg, 25, y(db), w - 25, y(db), grid, .8);
    label(bg, String(db), mono ? 15 : w / 2, y(db), 11);
  }
  names.forEach((name, i) => {
    const x = center(i);
    bg.fillStyle = '#e5e3df';
    bg.fillRect(x - width / 2, top, width, bottom - top);
    if (truePeak) line(bg, x - width / 2 - 4, y(threshold), x + width / 2 + 4, y(threshold), hot);
    label(bg, name, x, bottom + 14, 13, ink, 'center', 700);
  });
  label(bg, unit, w / 2, h - 10);
  return frame => {
    const layers = frame?.comparison ?? [{ reading: frame, label: '', color: undefined }];
    const row = Math.min(17, (top - 6) / layers.length);
    layers.forEach(({ reading, label: tag, color }, j) => {
      names.forEach((_, i) => {
        const ch = i ? 'right' : 'left';
        const v = truePeak ? reading?.truePeak?.[ch] : reading?.[ch];
        const rms = !truePeak && v ? rmsValue(reading[ch].rms, levels) : -Infinity;
        const shown = max ? v?.hold : rmsOnly ? rms : v?.peak;
        const x = center(i);
        if (row >= 9 || !j) label(c, (tag ? tag + '  ' : '') + (v ? number(shown) : '—'), x,
          top / 2 + (row < 9 ? 0 : (j - (layers.length - 1) / 2) * row), Math.max(9, Math.min(color ? 13 : 18, row)),
          color ?? (shown >= threshold ? hot : ink), 'center', 750);
        if (!v) return;
        const a = x - width / 2, b = a + width;
        const end = y(rmsOnly ? rms : v.peak);
        const lane = a + width * (j + .5) / layers.length;
        c.globalAlpha = color ? .23 : 1;
        c.fillStyle = color ?? (!truePeak && levels.display === 'both' ? '#8b9bea' : blue);
        c.fillRect(a, end, width, bottom - end);
        if (!truePeak && levels.display === 'both') {
          c.fillStyle = color ?? blue;
          c.fillRect(a, y(rms), width, bottom - y(rms));
        }
        c.globalAlpha = 1;
        if (color) line(c, lane, bottom, lane, end, color, width / layers.length * .5);
        if (end < bottom) line(c, a, end, b, end, color ?? blue, 2);
        if (!rmsOnly && (truePeak || levels.hold !== 0) && v.hold > floor) {
          if (color) c.setLineDash([2, 2]);
          line(c, a - 2, y(v.hold), b + 2, y(v.hold), color ?? (v.hold >= threshold ? hot : ink), 2);
          c.setLineDash([]);
        }
        if (!truePeak && levels.cumulative === 'on') marker(c, lane, y(rmsValue(reading[ch].meanRms, levels)), color);
      });
    });
  };
};

const bars = (truePeak: boolean): MakeInstrument => (area, bg) => {
  const { ctx: c, w, h, mono, settings } = area;
  if (portrait(w, h)) return verticalBars(truePeak)(area, bg);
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
  const draw = (frame: Readings | null, color?: string, tag?: string, row = 0, count = 1) => {
    for (let i = 0; i < rows.length; i++) {
      const y = rows[i];
      const channel = i === 0 ? 'left' : 'right';
      const value = truePeak ? frame?.truePeak?.[channel] : frame?.[channel];
      const rms = !truePeak && frame?.[channel] ? rmsValue(frame[channel].rms, levels) : -Infinity;
      if (value) {
        const end = pos(rmsOnly ? rms : value.peak);
        if (color) c.globalAlpha = .22;
        c.fillStyle = color ?? (truePeak || levels.display !== 'both' ? blue : '#8b9bea');
        c.fillRect(x, y - height / 2, end - x, height);
        if (!truePeak && levels.display === 'both') {
          c.fillStyle = color ?? blue;
          c.fillRect(x, y - height / 2, pos(rms) - x, height);
        }
        if (color) {
          c.globalAlpha = .86;
          const center = y + height * ((row + .5) / count - .5);
          line(c, x, center, end, center, color, Math.max(1, height / count * .57));
        }
        if (end > x) line(c, end, y - height / 2, end, y + height / 2, color ?? blue, 2);
        if (!rmsOnly && (truePeak || levels.hold !== 0) && value.hold > floor) {
          const peak = pos(value.hold);
          if (color) c.setLineDash([2, 2]);
          line(c, peak, y - height / 2 - 1, peak, y + height / 2 + 1, color ?? (value.hold >= threshold ? hot : ink), 2);
          if (color) c.setLineDash([]);
        }
      }
      if (value && !truePeak && levels.cumulative === 'on') {
        marker(c, pos(rmsValue(frame[channel].meanRms, levels)), y + height * ((row + .5) / count - .5), color);
      }
      const shown = maximum ? value?.hold : rmsOnly ? rms : value?.peak;
      c.globalAlpha = 1;
      if (color) {
        const step = Math.min(17, y0 / rows.length / count);
        if (step >= 10 || !row) label(c, tag + '  ' + (value ? number(shown) : '—'), w - 6,
          y + (step >= 10 ? (row - (count - 1) / 2) * step : 0), Math.min(12, Math.max(10, step - 1)), color, 'right', 700);
      } else label(c, number(shown) + unit, w - 11, y, w > 280 ? 13 : 11,
        shown >= (truePeak ? threshold : 0) ? hot : ink, 'right', 700);
    }
  };
  return frame => {
    if (!frame?.comparison) return draw(frame);
    frame.comparison.forEach(({ reading, label, color }, i, layers) => draw(reading, color, label, i, layers.length));
  };
};

const vu: MakeInstrument = ({ ctx: c, w, h, mono, settings }, bg) => {
  const count = mono ? 1 : 2;
  const stacked = !mono && portrait(w, h);
  const width = (w - 8) / (stacked ? 1 : count);
  const height = stacked ? h / 2 : h;
  const r = Math.max(14, Math.min(width * 0.47, height - 50));
  const angle = (v: number) => -Math.PI / 2 + (clamp(10 ** ((v - 3) / 20)) - 0.5) * 1.69;
  const marked = r >= 118 ? [-20, -10, -7, -5, -3, -1, 0, 1, 3] :
    r >= 78 ? [-20, -10, -5, -3, 0, 1, 3] :
    r >= 52 ? [-20, -10, -5, 0, 3] : r >= 35 ? [-20, -5, 0, 3] : [-20, 0, 3];
  const origin = (i: number) => (height + r) / 2 - 2 + (stacked ? i * height : 0);
  const center = (i: number) => stacked ? w / 2 : 4 + width * (i + 0.5);
  const mean = (value: number, x: number, y: number, color?: string) => {
    if (settings.vu.cumulative !== 'on' || value === undefined) return;
    const a = angle(vuValue(value, settings.vu));
    marker(c, x + Math.cos(a) * r, y + Math.sin(a) * r, color);
  };
  for (let i = 0; i < count; i++) {
    const x = center(i), y = origin(i);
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
    if (r >= 24) label(bg, 'VU', x, y - r * 0.61, r < 70 ? 12 : 15, ink, 'center', 600);
  }
  const names = mono ? ['Mono'] : channels(settings.vu.channels);
  return frame => {
    for (let i = 0; i < count; i++) {
      const x = center(i), y = origin(i);
      if (frame?.comparison) {
        const layers = frame.comparison;
        layers.forEach(({ reading, color, label: tag }, k) => {
          const ch = i ? reading?.right : reading?.left;
          const value = vuValue(ch?.vu, settings.vu);
          if (ch) {
            const a = angle(value);
            c.globalAlpha = .8;
            line(c, x, y, x + Math.cos(a) * (r + 4), y + Math.sin(a) * (r + 4), color, 2.4);
            c.globalAlpha = 1;
          }
          mean(ch?.meanVu, x, y, color);
          const span = (width - 4) / layers.length;
          if (span >= 34) {
            label(c, (span >= 49 ? tag + ' ' : '') + (ch ? number(value) : '—'),
              x + span * (k - (layers.length - 1) / 2), y + 18, span < 47 ? 10 : 11, color, 'center', 700);
          } else if (!k) label(c, tag + ' ' + number(value), x, y + 18, 12, color, 'center', 700);
        });
        dot(c, x, y, 4, ink);
        label(c, names[i], x - r * .68, y - 1, 10);
        continue;
      }
      const value = vuValue((i ? frame?.right : frame?.left)?.vu, settings.vu);
      const a = angle(value);
      line(c, x, y, x + Math.cos(a) * (r + 4), y + Math.sin(a) * (r + 4), blue, 2);
      mean((i ? frame?.right : frame?.left)?.meanVu, x, y);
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
    const read = (key: string, source = frame) => {
      if (!dynamics) return loudnessText(source, key, settings.loudness);
      const value = source?.dynamics?.[key];
      return value === undefined ? '—' : number(value) + (key === 'range' ? ' LU' : ' dB');
    };
    if (frame?.comparison) {
      // Numeric values stay separate and readable. The colored markers
      // above them share one absolute scale for the primary measurement.
      const layers = frame.comparison;
      c.clearRect(0, h * .195, w, h * .805);
      const y = h * .295, left = 14, width = w - 28;
      const low = dynamics ? 0 : -48;
      const high = dynamics ? 30 : 0;
      const x = (value: number) => left + width * clamp((value - low) / (high - low));
      line(c, left, y, w - left, y, grid, 8);
      if (!dynamics && target !== null) line(c, x(target), y - 9, x(target), y + 9, ink, 1);
      const row = Math.min(32, h * .45 / layers.length);
      const titles = dynamics ? { range: 'LRA', crest: 'Crest', plr: 'PLR' } :
        { integrated: 'Integrated', momentary: 'Momentary', shortTerm: 'Short-term' };
      const keys = [primary, ...secondary];
      const column = (w - 29) / 3;
      keys.forEach((key, i) => label(c, titles[key], 25 + column * (i + .5), h * .48,
        Math.max(8, Math.min(12, column / 6)), soft, 'center', 600));
      layers.forEach(({ reading, color, label: tag }, i) => {
        const field = !dynamics && primary === 'integrated' && settings.loudness.reference === 'legacy' ? 'ungated' : primary;
        const level = (dynamics ? reading?.dynamics : reading?.loudness)?.[field];
        if (Number.isFinite(level)) {
          const end = x(level);
          c.globalAlpha = .23;
          line(c, left, y, end, y, color, 8);
          c.globalAlpha = .9;
          line(c, end, y - 8, end, y + 8, color, 3);
          c.globalAlpha = 1;
        }
        if (row < 9 && i >= 1) return;
        const cy = row < 9 ? h * .74 : h * .515 + (i + .5) * row;
        const size = Math.max(9, Math.min(row * .75, 16, column / 5.8));
        label(c, tag, 12, cy, size, color, 'center', 800);
        keys.forEach((key, j) => {
          const text = reading ? read(key, reading) : '—';
          label(c, text, 25 + column * (j + .5), cy, Math.min(size, column / (text.length * .64)), color, 'center', j ? 600 : 800);
        });
      });
      return;
    }
    label(c, read(primary), w / 2, h * 0.35, big, blue, 'center', 800, w - 12);
    label(c, read(secondary[0]), w * 0.25, h * 0.83, small, blue, 'center', 700, w / 2 - 8);
    label(c, read(secondary[1]), w * 0.75, h * 0.83, small, blue, 'center', 700, w / 2 - 8);
  };
};

const scale = (balance: boolean): MakeInstrument => ({ ctx: c, w, h, settings }, bg) => {
  const x = w * 0.1;
  const y = h * 0.68;
  const session = (f: Readings, color?: string) => {
    if (settings[balance ? 'balance' : 'correlation'].cumulative !== 'on') return;
    const value = balance ? f?.meanBalance : f?.meanCorrelation;
    if (value === undefined) return;
    marker(c, w / 2 + value * (w / 2 - x), y + 4, color);
    if (!color && h >= 106) label(c, 'Avg  ' + (balance ? balanceText(value, settings.balance.readout) :
      value.toFixed(2)), w / 2, h * .535, 11, sessionColor, 'center', 700);
  };
  line(bg, x, y, w - x, y, '#8c8884', 1.5);
  for (const v of [-1, 0, 1]) {
    const px = w / 2 + v * (w / 2 - x);
    line(bg, px, y - 6, px, y + 6, ink);
    label(bg, balance ? ['L', 'C', 'R'][v + 1] : v === 1 ? '+1.0' : v.toFixed(1), px, y + 20, 11);
  }
  return frame => {
    if (frame?.comparison) {
      const layers = frame.comparison;
      const span = (w - 8) / layers.length;
      layers.forEach(({ reading, color, label: tag }, i) => {
        session(reading, color);
        const n = balance ? reading?.balance : reading?.correlation;
        const text = n === undefined ? '—' : balance ? balanceText(n, settings.balance.readout) : n.toFixed(2);
        const cx = 4 + (i + .5) * span;
        label(c, tag, cx, h * .15, 12, color, 'center', 800);
        if (span >= 40) label(c, text, cx, h * .38, Math.min(h * .23, span / (text.length * .72)), color, 'center', 800);
        if (n !== undefined) {
          const px = w / 2 + n * (w / 2 - x);
          c.globalAlpha = .74;
          line(c, px, y - 10, px, y + 8, color, 2);
          dot(c, px, y - 5 + 10 * (i / (layers.length - 1)), 5, color);
          c.globalAlpha = 1;
        }
      });
      return;
    }
    session(frame);
    const value = balance ? frame?.balance : frame?.correlation;
    const text = value === undefined ? '—' : balance ? balanceText(value, settings.balance.readout) : (value > 0 ? '+' : '') + value.toFixed(2);
    label(c, text, w / 2, h * 0.28, Math.min(60, balance && settings.balance.readout === 'db' ? w * 0.14 : w * 0.18, h * 0.42), blue, 'center', 800);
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

  const peak = (p?: Float32Array) => {
    if (!p) return .001;
    let max = 0.001;
    if (gain === 'auto') {
      for (let i = 0; i < p.length; i += 2) {
        const a = p[i], b = p[i + 1];
        max = Math.max(max, xy ? (Math.abs(a) + Math.abs(b)) ** 2 : a * a + b * b);
      }
    }
    return max;
  };
  const draw = (p: Float32Array, max: number, color?: string) => {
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
      c.fillStyle = color ?? '#315bda50';
      if (color) c.globalAlpha = .17;
      c.fill();
      if (color) c.globalAlpha = .85;
      c.lineWidth = 1.6;
      c.strokeStyle = color ?? blue;
      c.stroke();
      return;
    }
    c.save();
    c.beginPath();
    if (xy) c.rect(x - r, y - r, 2 * r, 2 * r);
    else c.arc(x, y, r, 0, 2 * Math.PI);
    c.clip();
    c.fillStyle = color ?? '#002fa7af';
    // One translucent fill per layer avoids thousands of individual
    // composites and keeps dense points from obscuring the other tracks.
    const points = trace === 'line' ? null : new Path2D();
    c.beginPath();
    for (let i = 0; i < p.length; i += 2) {
      const px = x + (xy ? p[i + 1] - p[i] : p[i]) * scale;
      const py = y - (xy ? p[i + 1] + p[i] : p[i + 1]) * scale;
      if (trace !== 'dots') c.lineTo(px, py);
      points?.rect(px - .8, py - .8, 1.6, 1.6);
    }
    if (points) c.fill(points);
    if (trace !== 'dots') {
      c.lineWidth = trace === 'line' ? 1 : 0.65;
      c.strokeStyle = color ?? (trace === 'line' ? '#002fa78a' : '#002fa729');
      if (color) c.globalAlpha = trace === 'line' ? .5 : .2;
      c.stroke();
    }
    c.restore();
  };
  const session = settings.image.cumulative === 'on';
  const envelope = (rays: Float32Array, max: number, color?: string) => {
    const scale = r * (gain === 'auto' ? .95 / Math.sqrt(max) : 10 ** (Number(gain) / 20));
    c.save();
    c.strokeStyle = color ?? sessionColor;
    c.lineWidth = 1.8;
    c.setLineDash([6, 3]);
    c.beginPath();
    const n = rays.length;
    for (let i = polar ? -n / 4 : 0; i <= (polar ? n / 4 : n); i++) {
      const theta = i * 2 * Math.PI / n;
      const length = Math.min(r, scale * Math.max(rays[(n + i) % n], polar ? rays[i + n / 2] : 0));
      const a = length * Math.sin(theta), b = length * Math.cos(theta);
      c.lineTo(x + (xy ? Math.min(r, Math.max(-r, b - a)) : a), y - (xy ? Math.min(r, Math.max(-r, b + a)) : b));
    }
    c.stroke();
    c.restore();
  };
  return frame => {
    const layers = frame?.comparison ?? [{ reading: frame, color: undefined }];
    let max = .001;
    for (const { reading } of layers) {
      max = Math.max(max, peak(reading?.scope));
      if (session && reading?.meanRays) {
        const radius = Math.max(...reading.meanRays);
        max = Math.max(max, radius * radius * (xy ? 2 : 1));
      }
    }
    for (const { reading, color } of layers) {
      c.save();
      if (color) c.globalAlpha = .48;
      if (reading?.scope) draw(reading.scope, max, color);
      c.restore();
      if (session && reading?.meanRays) envelope(reading.meanRays, max, color);
    }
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
