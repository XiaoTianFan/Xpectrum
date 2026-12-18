import type { Readings } from '../../lib/metering/analyzer';
import { HISTORY, MeterId, SPECTRUM_BINS, WAVE_COLUMNS } from '../../lib/metering/catalog';
import { frequencyScale } from '../../lib/metering/frequency';
import { defaults, type Settings } from '../../lib/metering/settings';
import { drawProbe, plotWidth } from './frequencyProbe';
import { pitchPlot } from './staff';
import { Area, blue, channels, grid, hot, ink, instruments, label, line, portrait, sessionColor, soft } from './instruments';

const palettes = {
  blue: [[12, 22, 66], [4, 41, 162], [48, 88, 233], [147, 174, 255], [250, 252, 255]],
  heat: [[20, 12, 54], [111, 22, 119], [207, 57, 63], [253, 158, 39], [255, 252, 191]],
  gray: [[8, 10, 12], [255, 255, 255]],
};

// Keep up to 30 seconds of half-dB intensities. Changing the palette, floor
// or time window can redraw past columns without rerunning any FFTs.
export class Waterfall {
  private canvas = document.createElement('canvas');
  private context: CanvasRenderingContext2D;
  private stripe: ImageData;
  private column = -1;
  private values: Uint8Array;
  private colors = new Uint8ClampedArray(256 * 4);
  private options: Settings['waterfall'];

  private layers?: Map<string, Waterfall>;
  private rgb?: number[];
  private rate = 48000;

  constructor(color?: string) {
    this.canvas.width = 30 * 25;
    this.canvas.height = SPECTRUM_BINS / 2;
    this.values = new Uint8Array(this.canvas.width * this.canvas.height);
    this.context = this.canvas.getContext('2d')!;
    this.stripe = this.context.createImageData(1, this.canvas.height);
    if (color) {
      this.context.fillStyle = color;
      const hex = this.context.fillStyle;
      this.rgb = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
    }
    this.configure(defaults.waterfall);
  }

  configure(options: Settings['waterfall']) {
    const recolor = this.options?.palette !== options.palette || this.options?.floor !== options.floor;
    this.options = options;
    this.layers?.forEach(layer => layer.configure(options));
    if (!recolor) return;
    const palette = palettes[options.palette];
    // Index zero is transparent and reserved for missing history.
    for (let i = 1; i < 256; i++) {
      const db = (i - 1) / 2 - 120;
      const t = Math.max(0, Math.min(1, 1 - db / options.floor)) * (palette.length - 1);
      const j = Math.min(palette.length - 2, Math.floor(t));
      for (let k = 0; k < 3; k++) {
        this.colors[i * 4 + k] = this.rgb?.[k] ?? (palette[j][k] + (palette[j + 1][k] - palette[j][k]) * (t - j));
      }
      this.colors[i * 4 + 3] = this.rgb ? 210 * t / (palette.length - 1) : 255;
    }
    if (this.column >= 0) {
      const { width, height } = this.canvas;
      const pixels = this.context.createImageData(width, height);
      for (let x = 0; x < width; x++) {
        for (let y = 0; y < height; y++) this.paint(pixels.data, width * y + x, this.values[x * height + y]);
      }
      this.context.putImageData(pixels, 0, 0);
    }
  }

  private paint(rgba: Uint8ClampedArray, pixel: number, intensity: number) {
    const start = pixel * 4, offset = intensity * 4;
    rgba[start] = this.colors[offset];
    rgba[start + 1] = this.colors[offset + 1];
    rgba[start + 2] = this.colors[offset + 2];
    rgba[start + 3] = this.colors[offset + 3];
  }

  snapshot() {
    const copy = new Waterfall();
    copy.rgb = this.rgb;
    copy.column = this.column;
    copy.rate = this.rate;
    copy.values.set(this.values);
    copy.options = undefined;
    copy.configure(this.options);
    if (this.layers) copy.layers = new Map([...this.layers].map(([k, layer]) => [k, layer.snapshot()]));
    return copy;
  }

  add(frame: Readings | null) {
    if (frame?.comparison) {
      this.layers ??= new Map();
      for (const { label, color, reading } of frame.comparison) {
        let layer = this.layers.get(label);
        if (!layer) {
          layer = new Waterfall(color);
          layer.configure(this.options);
          this.layers.set(label, layer);
        }
        layer.add(reading);
      }
      return;
    }
    this.layers = undefined;
    if (frame) this.rate = frame.rate;
    const { width, height } = this.canvas;
    if (!frame?.waterfall) {
      if (this.column !== -1) {
        this.context.clearRect(0, 0, width, height);
        this.values.fill(0);
      }
      this.column = -1;
      return;
    }
    const column = Math.floor(frame.seconds * 25 + 1e-6);
    if (column === this.column) return;
    const first = this.column === -1 ? column : Math.max(this.column + 1, column - width + 1);
    for (let x = first; x <= column; x++) {
      for (let y = 0; y < height; y++) {
        const i = 2 * (height - 1 - y);
        const power = Math.max(frame.waterfall[i], frame.waterfall[i + 1]);
        const level = 1 + Math.max(0, Math.min(240, Math.round((power + 120) * 2)));
        this.values[(x % width) * height + y] = level;
        this.paint(this.stripe.data, y, level);
      }
      this.context.putImageData(this.stripe, x % width, 0);
    }
    this.column = column;
  }

  draw(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, rate = this.rate) {
    if (this.layers) {
      ctx.save();
      ctx.globalCompositeOperation = 'multiply';
      const scale = frequencyScale(rate);
      for (const layer of this.layers.values()) {
        const height = h * scale.position(frequencyScale(layer.rate).high);
        layer.draw(ctx, x, y + h - height, w, height);
      }
      ctx.restore();
      return;
    }
    if (this.column < 0) return;
    const { width, height } = this.canvas;
    const count = this.options.seconds * 25;
    const start = (this.column + 1 - count + width) % width;
    const first = Math.min(width - start, count);
    const span = first / count * w;
    ctx.drawImage(this.canvas, start, 0, first, height, x, y, span, h);
    if (first < count) ctx.drawImage(this.canvas, 0, 0, count - first, height, x + span, y, w - span, h);
  }
}

function waveRadius(height: number, count: number) {
  return Math.max(1, height / count / 2 - 8);
}

type HistoryScale = { seconds: number; low: number; high: number };

export function historyScale(frame?: Readings, options = defaults.history): HistoryScale {
  if (frame?.comparison) {
    const scales = frame.comparison.map(l => historyScale(l.reading, options));
    return {
      low: Math.min(...scales.map(s => s.low)), high: Math.max(...scales.map(s => s.high)),
      seconds: Math.max(...scales.map(s => s.seconds)),
    };
  }
  const data = frame?.history;
  const blocks = data?.blocks ?? 0;
  const seconds = options.seconds || [5, 10, 20, 30].find(n => n * 10 >= blocks) || 60;
  let low = options.floor || -30, high = 0;
  if (data?.history) {
    for (let row = 0; row < 2; row++) {
      if (options.series === (row ? 'momentary' : 'shortTerm')) continue;
      for (let i = Math.max(0, blocks - seconds * 10); i < blocks; i++) {
        const value = data.history[row * HISTORY + i % HISTORY];
        if (!Number.isFinite(value)) continue;
        if (!options.floor && value < low) low = value < -48 ? -72 : -48;
        if (value > 0) high = 6;
      }
    }
  }
  return { seconds, low, high };
}

function axis(area: Area, id: MeterId, range: HistoryScale) {
  const { ctx: c, w, h, rate, mono, settings } = area;
  const { x, width } = plotWidth(id, w);
  const y = 11, height = h - y - 31;
  const time = id === 'history' ? range.seconds : id === 'waterfall' ? settings.waterfall.seconds :
    id === 'waveform' ? settings.waveform.seconds : 0;
  const fontSize = w >= 320 && h >= 135 ? 11 : 10;
  const xTick = (ratio: number, text?: string) => {
    const xx = x + width * ratio;
    line(c, xx, y, xx, y + height, text ? grid : '#e8e5df', 0.8);
    if (text) label(c, text, xx, y + height + 14, fontSize);
  };
  const yTick = (ratio: number, text?: string) => {
    const yy = y + height * (1 - ratio);
    line(c, x, yy, x + width, yy, grid, 0.8);
    if (text) label(c, text, x - 7, yy, fontSize, soft, 'right');
  };
  const freqTicks = (length: number, spacing: number, draw: typeof xTick) => {
    const { low, high, position } = frequencyScale(rate, id === 'spectrum' ? settings.spectrum : undefined);
    const labelHz = (hz: number) => hz >= 1000 ? Number((hz / 1000).toFixed(1)) + 'k' : String(hz);
    const ticks = [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000];
    if (id === 'spectrum' && settings.spectrum.axis === 'linear') {
      const target = (high - low) / Math.max(2, Math.floor(length / 60));
      const step = [100, 200, 250, 500, 1000, 2000, 2500, 5000, 10000].find(n => n >= target) ?? 10000;
      ticks.length = 0;
      for (let hz = step; hz < high; hz += step) ticks.push(hz);
    }
    draw(0, labelHz(low));
    let previous = 0;
    for (const hz of ticks) {
      if (hz <= low || hz >= high) continue;
      const ratio = position(hz);
      if (ratio * length - previous > spacing && (1 - ratio) * length > spacing) {
        draw(ratio, labelHz(hz));
        previous = ratio * length;
      } else draw(ratio);
    }
    draw(1, labelHz(high));
  };
  if (id === 'spread' && portrait(w, h)) {
    freqTicks(height, 18, yTick);
    for (let i = 0; i <= 4; i++) xTick(i / 4, String(Math.abs(1 - i / 2)));
    line(c, x + width / 2, y, x + width / 2, y + height, '#96928b');
    label(c, 'Hz', 15, h - 16, 10);
    label(c, 'Side energy', x + width / 2, h - 6, 10);
    return { x, y, width, height };
  }
  if (time) {
    const divisions = time === 1 ? (width < 280 ? 2 : 4) : time === 3 ? 3 :
      time >= 30 ? (width < 255 ? 3 : 6) : time === 20 ? 4 : 5;
    for (let i = 0; i <= divisions; i++) {
      const seconds = time * (divisions - i) / divisions;
      xTick(i / divisions, i === divisions ? 'Now' : '−' + seconds + 's');
    }
  } else {
    freqTicks(width, 30, xTick);
    label(c, 'Hz', x + width / 2, h - 5, 9);
  }
  if (id === 'waveform') {
    const options = settings.waveform;
    const overlay = !mono && options.mode === 'overlay';
    const count = mono || overlay ? 1 : 2;
    const names = channels(options.channels);
    const full = Number(10 ** (-Number(options.gain) / 20)).toFixed(options.gain ? 2 : 0);
    for (let i = 0; i < count; i++) {
      const cy = y + (i + 0.5) * height / count;
      const radius = waveRadius(height, count);
      if (overlay && area.comparing) label(c, names.join('/'), 11, cy, 10, ink, 'center', 700);
      else if (overlay) {
        label(c, names[0], 11, cy - 9, 12, blue, 'center', 700);
        label(c, names[1], 11, cy + 9, 12, hot, 'center', 700);
      } else label(c, mono ? 'M' : names[i], 11, cy, 12, ink, 'center', 700);
      for (const step of [-1, 0, 1]) {
        if (!step || radius > 12) {
          label(c, step === 0 ? '0' : (step < 0 ? '-' : '') + full, x - 5, cy - radius * step, 10, soft, 'right');
        }
        line(c, x, cy - radius * step, x + width, cy - radius * step, step ? grid : '#b8b4ad');
      }
    }
  } else if (id === 'waterfall') {
    freqTicks(height, 12, yTick);
    label(c, 'Hz', 18, h - 16, 10);
  } else if (id === 'correlation') {
    yTick(0, '-1');
    yTick(0.5, '0');
    yTick(1, '+1');
    line(c, x, y + height / 2, x + width, y + height / 2, '#96928b');
  } else {
    const count = id === 'spread' ? 5 : id === 'history' ? 6 : 8;
    for (let i = 0; i <= count; i++) {
      const text = id === 'spread' ? (i / count).toFixed(1) :
        id === 'history' ? String(range.low + i * (range.high - range.low) / count) :
        String(settings.spectrum.floor * (1 - i / count));
      yTick(i / count, height < 124 && i % 2 && i < count ? undefined : text);
    }
    if (id !== 'spread') {
      c.save();
      c.translate(11, y + height / 2);
      c.rotate(-Math.PI / 2);
      label(c, id === 'history' ? 'LUFS' : 'dBFS', 0, 0, 10);
      c.restore();
    }
  }
  return { x, y, width, height };
}

// Cache grids, axes and labels for the current scale. Canvas drawing is driven
// by fresh analysis data and resize/visibility events, never by React ticks.
export function makePlot(a: Area, id: MeterId, base: HTMLCanvasElement, range: HistoryScale, waterfall?: Waterfall) {
  const { ctx: c, w, h, settings } = a;
  const vertical = id === 'spread' && portrait(w, h);
  const multiband = id === 'correlation' && settings.correlation.mode === 'bands';
  const instrument = id === 'pitch' ? pitchPlot : multiband ? undefined : instruments[id];
  if (id === 'waterfall') waterfall.configure(settings.waterfall);
  base.width = c.canvas.width;
  base.height = c.canvas.height;
  const bg = base.getContext('2d')!;
  bg.setTransform(c.getTransform());
  const restore = () => {
    c.clearRect(0, 0, w, h);
    c.drawImage(base, 0, 0, w, h);
  };
  if (instrument) {
    const update = instrument(a, bg);
    return (frame: Readings | null) => { restore(); update(frame); };
  }
  const { x, y, width, height } = axis({ ...a, ctx: bg }, id, range);
  const gradient = c.createLinearGradient(0, y, 0, y + height);
  gradient.addColorStop(0, '#214de78c');
  gradient.addColorStop(1, '#768df51a');

  const scale = frequencyScale(a.rate, id === 'spectrum' ? settings.spectrum : undefined);
  // Collapse subpixel waveform columns into their full min/max extent.
  // Keep both transients even when displaying many takes on a narrow phone.
  const columns = Math.max(1, Math.min(WAVE_COLUMNS, Math.ceil(width * c.canvas.width / w)));
  const layer = (frame: Readings, color?: string) => {
    c.save();
    c.beginPath();
    c.rect(x, y, width, height);
    c.clip();
    const source = frequencyScale(frame.rate, id === 'spectrum' ? settings.spectrum : undefined);
    const span = width * scale.position(source.high);
    // This layer may end below the treble range selected for comparison.
    if (id === 'spectrum' && span <= 0) {
      c.restore();
      return;
    }
    if (color) c.globalAlpha = .9;
    if (id === 'spectrum' && frame.spectrum) {
      const trace = (data: Float32Array, kind: 'live' | 'hold' | 'average') => {
        c.beginPath();
        for (let i = 0; i < data.length; i++) {
          c.lineTo(x + i * span / (data.length - 1), y + Math.min(1, Math.max(0, data[i] / settings.spectrum.floor)) * height);
        }
        const hold = kind === 'hold';
        const average = kind === 'average';
        c.globalAlpha = color ? .9 : 1;
        c.strokeStyle = color ?? (average ? sessionColor : hold ? '#7189dc' : blue);
        c.lineWidth = hold ? 1 : 1.6;
        if (hold || average) c.setLineDash(hold ? [2, 3] : [7, 4]);
        c.stroke();
        if (hold || average) c.setLineDash([]);
        else {
          c.lineTo(x + span, y + height);
          c.lineTo(x, y + height);
          if (color) c.globalAlpha = .115;
          c.fillStyle = color ?? gradient;
          c.fill();
        }
      };
      if (frame.hold && settings.spectrum.hold !== 'off') trace(frame.hold, 'hold');
      trace(frame.spectrum, 'live');
      if (settings.spectrum.cumulative === 'on' && frame.meanSpectrum) trace(frame.meanSpectrum, 'average');
    } else if (multiband && frame.bandCorrelation) {
      const values = frame.bandCorrelation;
      const dx = span / values.length;
      const zero = y + height / 2;
      for (let i = 0; i < values.length; i++) {
        const avg = frame.meanBands?.[i];
        if (settings.correlation.cumulative === 'on' && Number.isFinite(avg)) {
          const px = x + dx * (i + .5), py = zero - avg * (height / 2 - 1);
          c.globalAlpha = 1;
          line(c, px - dx * .48, py, px + dx * .48, py, color ?? sessionColor, 2.5);
        }
        const v = values[i];
        if (!Number.isFinite(v)) continue;
        const cx = x + dx * (i + 0.5), extent = v * height / 2;
        const fill = color ?? (v < 0 ? hot : blue);
        if (color) c.globalAlpha = .28;
        c.fillStyle = fill;
        c.fillRect(cx - dx * 0.34, zero, dx * 0.68, Math.abs(extent) > 1 ? -extent : v < 0 ? 1 : -1);
        if (color) {
          c.globalAlpha = .9;
          line(c, cx - dx * .34, zero - extent, cx + dx * .34, zero - extent, color, 3);
        } else if (dx >= 48 && height > 72) {
          label(c, (v > 0 ? '+' : '') + v.toFixed(2), cx, zero + (v < 0 ? -12 : 12), 11, fill);
        }
      }
    } else if (id === 'spread' && frame.spread) {
      const dx = (vertical ? height * scale.position(source.high) : span) / frame.spread.length;
      const center = x + width / 2;
      const spread = (values: Float32Array, avg: boolean) => {
        const bars = settings.spread.style === 'bars' && !avg;
        const tint = color ?? (avg ? sessionColor : blue);
        c.fillStyle = tint;
        c.strokeStyle = tint;
        c.lineWidth = avg ? 1.8 : 2;
        if (avg) c.setLineDash([6, 3]);
        c.globalAlpha = color ? (bars ? .3 : .9) : 1;
        const path = new Path2D();
        for (let i = 0; i < values.length; i++) {
          const d = dx * (i + .5);
          if (vertical) {
            const cy = y + height - d;
            const level = width / 2 * values[i];
            if (bars) c.fillRect(center - level, cy - dx * .35, level * 2, dx * .7);
            else path.lineTo(center + level, cy);
            if (bars && color) {
              path.moveTo(center + level, cy - dx * .35);
              path.lineTo(center + level, cy + dx * .35);
            }
          } else {
            const level = height * values[i];
            if (bars) c.fillRect(x + d - dx * .35, y + height, dx * .7, -level);
            else path.lineTo(x + d, y + height - level);
            if (bars && color) {
              path.moveTo(x + d - dx * .35, y + height - level);
              path.lineTo(x + d + dx * .35, y + height - level);
            }
          }
        }
        c.globalAlpha = color ? .9 : 1;
        c.stroke(path);
        if (vertical) {
          c.save();
          c.translate(2 * center, 0);
          c.scale(-1, 1);
          c.stroke(path);
          c.restore();
        }
      };
      spread(frame.spread, false);
      if (settings.spread.cumulative === 'on' && frame.meanSpread) spread(frame.meanSpread, true);
    } else if (id === 'history' && frame.history) {
      const { history, blocks } = frame.history;
      const count = range.seconds * 10;
      for (let line = 0; line <= 1; line++) {
        if (settings.history.series === (line ? 'momentary' : 'shortTerm')) continue;
        c.beginPath();
        let gap = true;
        for (let i = Math.max(0, count - blocks); i < count; i++) {
          const value = history[line * HISTORY + (blocks + i - count) % HISTORY];
          if (!Number.isFinite(value)) { gap = true; continue; }
          const px = x + i * width / (count - 1);
          const py = y + (range.high - value) / (range.high - range.low) * height;
          if (gap) c.moveTo(px, py);
          else c.lineTo(px, py);
          gap = false;
        }
        if (color) c.setLineDash(line ? [] : [4, 3]);
        c.strokeStyle = color ?? (line ? blue : '#788fe0');
        c.lineWidth = line ? 2 : 1.4;
        c.stroke();
      }
    } else if (id === 'waveform' && frame.wave) {
      const { values, head } = frame.wave;
      const { gain, mode } = settings.waveform;
      const overlay = !a.mono && mode === 'overlay';
      const count = a.mono || overlay ? 1 : 2;
      const dx = width / columns;
      const multiplier = 10 ** (Number(gain) / 20);
      const radius = waveRadius(height, count);
      for (let channel = 0; channel < (frame.mono ? 1 : 2); channel++) {
        const cy = y + ((overlay ? 0 : channel) + 0.5) * height / count;
        if (color) c.globalAlpha = mode === 'envelope' ? .13 : overlay ? .29 : .48;
        c.fillStyle = color ?? (mode === 'envelope' ? '#002fa74d' : overlay ? (channel ? '#c6411f9a' : '#002fa7ad') : blue);
        const bars = new Path2D();
        const top = mode === 'envelope' ? new Path2D() : undefined;
        const bottom = top && new Path2D();
        let index = 0;
        for (let i = 0; i < columns; i++) {
          const end = Math.floor((i + 1) * WAVE_COLUMNS / columns);
          let lo = Infinity, hi = -Infinity;
          for (; index < end; index++) {
            const j = 4 * ((head + index) % WAVE_COLUMNS) + 2 * channel;
            lo = Math.min(lo, values[j]);
            hi = Math.max(hi, values[j + 1]);
          }
          const min = Math.max(-1, Math.min(1, lo * multiplier));
          const max = Math.max(-1, Math.min(1, hi * multiplier));
          const left = x + dx * i;
          if (top) {
            const peak = radius * Math.max(Math.abs(min), Math.abs(max));
            top.lineTo(left, cy - peak);
            bottom.lineTo(left, cy + peak);
            bars.rect(left, cy - peak, dx, Math.max(.8, 2 * peak));
          } else bars.rect(left, cy - radius * max, dx, Math.max(.8, radius * (max - min)));
        }
        c.fill(bars);
        if (top) {
          if (color) c.globalAlpha = .84;
          c.strokeStyle = color ?? blue;
          c.lineWidth = 1.4;
          c.stroke(top);
          c.stroke(bottom);
        }
      }
    } else if (id === 'waterfall') waterfall.draw(c, x, y, width, height, a.rate);
    c.restore();
  };
  return (frame: Readings | null, probe?: number) => {
    restore();
    if (!frame) return;
    if (frame.comparison && id !== 'waterfall') {
      for (const { reading, color } of frame.comparison) if (reading) layer(reading, color);
    } else layer(frame);
    if (probe !== undefined) return drawProbe(c, id, probe, frame, settings, x, y, width, height, a.rate, vertical);
  };
}
