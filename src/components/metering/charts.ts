import type { Readings } from '../../lib/metering/analyzer';
import { HISTORY, maxHz, MeterId, MIN_HZ, SPECTRUM_BINS, WAVE_COLUMNS } from '../../lib/metering/catalog';
import { Area, blue, grid, ink, instruments, label, line, soft } from './instruments';

const thermal = new Uint8ClampedArray(256 * 4);
const palette = [[12, 22, 66], [4, 41, 162], [48, 88, 233], [147, 174, 255], [250, 252, 255]];
for (let i = 0; i < 256; i++) {
  const t = i / 255 * (palette.length - 1);
  const j = Math.min(palette.length - 2, Math.floor(t));
  for (let k = 0; k < 3; k++) thermal[i * 4 + k] = palette[j][k] + (palette[j + 1][k] - palette[j][k]) * (t - j);
  thermal[i * 4 + 3] = 255;
}

// Write only new columns. Draw the two parts of a circular image, without
// shifting a high-DPI canvas or reading the whole bitmap back each frame.
export class Waterfall {
  private canvas = document.createElement('canvas');
  private context: CanvasRenderingContext2D;
  private stripe: ImageData;
  private column = -1;

  constructor() {
    this.canvas.width = 250;
    this.canvas.height = SPECTRUM_BINS / 2;
    this.context = this.canvas.getContext('2d')!;
    this.stripe = this.context.createImageData(1, this.canvas.height);
  }

  add(frame: Readings | null) {
    const { width, height } = this.canvas;
    if (!frame || !frame.spectrum) {
      if (this.column !== -1) this.context.clearRect(0, 0, width, height);
      this.column = -1;
      return;
    }
    const column = Math.floor(frame.seconds * 25);
    if (column === this.column) return;
    const rgba = this.stripe.data;
    for (let y = 0; y < height; y++) {
      const i = 2 * (height - 1 - y);
      const power = Math.max(frame.spectrum[i], frame.spectrum[i + 1]);
      const offset = 4 * Math.max(0, Math.min(255, Math.round((power + 96) * 255 / 96)));
      const start = y * 4;
      rgba[start] = thermal[offset];
      rgba[start + 1] = thermal[offset + 1];
      rgba[start + 2] = thermal[offset + 2];
      rgba[start + 3] = 255;
    }
    const first = this.column === -1 ? column : Math.max(this.column + 1, column - width + 1);
    for (let x = first; x <= column; x++) this.context.putImageData(this.stripe, x % width, 0);
    this.column = column;
  }

  draw(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number) {
    if (this.column < 0) return;
    const { width, height } = this.canvas;
    const head = (this.column + 1) % width;
    const span = (width - head) / width * w;
    ctx.drawImage(this.canvas, head, 0, width - head, height, x, y, span, h);
    if (head > 0) ctx.drawImage(this.canvas, 0, 0, head, height, x + span, y, w - span, h);
  }
}

function waveRadius(height: number, count: number) {
  return Math.max(1, height / count / 2 - 8);
}

type HistoryScale = { seconds: number; low: number; high: number };

export function historyScale(frame?: Readings): HistoryScale {
  const blocks = frame?.loudness?.blocks;
  const seconds = [5, 10, 20, 30].find(n => n * 10 >= blocks) ?? 60;
  let low = -30, high = 0;
  for (const value of frame?.loudness?.history ?? []) {
    if (!Number.isFinite(value)) continue;
    if (value < low) low = value < -48 ? -72 : -48;
    if (value > 0) high = 6;
  }
  return { seconds, low, high };
}

function axis(area: Area, id: MeterId, range: HistoryScale) {
  const { ctx: c, w, h, rate, mono } = area;
  const x = id === 'spread' ? 36 : id === 'waveform' ? 46 : 48;
  const y = 11, width = w - x - 20, height = h - y - 31;
  const time = id === 'history' ? range.seconds : id === 'waterfall' ? 10 : id === 'waveform' ? 3 : 0;
  const fontSize = w >= 320 && h >= 135 ? 11 : 10;
  const freq = (hz: number) => Math.log(hz / MIN_HZ) / Math.log(maxHz(rate) / MIN_HZ);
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
  const ticks = [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000];
  const labelHz = (hz: number) => hz >= 1000 ? (hz / 1000) + 'k' : String(hz);
  const spaced = (length: number, spacing: number, draw: typeof xTick) => {
    let previous = -Infinity;
    for (const hz of ticks) {
      if (hz > maxHz(rate)) break;
      const ratio = freq(hz);
      if (ratio * length - previous > spacing && ((1 - ratio) * length > spacing || ratio === 1)) {
        draw(ratio, labelHz(hz));
        previous = ratio * length;
      } else draw(ratio);
    }
    if (maxHz(rate) !== 20000) draw(1, (maxHz(rate) / 1000).toFixed(1) + 'k');
  };
  if (time) {
    const divisions = time === 3 ? 3 : time >= 30 ? (width < 255 ? 3 : 6) : time === 20 ? 4 : 5;
    for (let i = 0; i <= divisions; i++) xTick(i / divisions, i === divisions ? 'Now' : '−' + Math.round(time * (1 - i / divisions)) + 's');
  } else {
    spaced(width, 27, xTick);
    label(c, 'Hz', x + width / 2, h - 5, 9);
  }
  if (id === 'waveform') {
    const count = mono ? 1 : 2;
    for (let i = 0; i < count; i++) {
      const cy = y + (i + 0.5) * height / count;
      const radius = waveRadius(height, count);
      label(c, mono ? 'M' : i === 0 ? 'L' : 'R', 13, cy, 12, ink, 'center', 700);
      for (const step of [-1, 0, 1]) {
        label(c, String(step), x - 7, cy - radius * step, 10, soft, 'right');
        line(c, x, cy - radius * step, x + width, cy - radius * step, step ? grid : '#b8b4ad');
      }
    }
  } else if (id === 'waterfall') {
    spaced(height, 12, yTick);
    label(c, 'Hz', 18, h - 16, 10);
  } else {
    const count = id === 'spread' ? 5 : id === 'history' ? 6 : 8;
    for (let i = 0; i <= count; i++) {
      const text = id === 'spread' ? (i / count).toFixed(1) :
        id === 'history' ? String(range.low + i * (range.high - range.low) / count) : String((i - count) * 12);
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
  const { ctx: c, w, h } = a;
  const instrument = instruments[id];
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

  return (frame: Readings | null) => {
    restore();
    if (!frame) return;
    c.save();
    c.beginPath();
    c.rect(x, y, width, height);
    c.clip();
    if (id === 'spectrum' && frame.spectrum) {
      const trace = (data: Float32Array, hold: boolean) => {
        c.beginPath();
        for (let i = 0; i < data.length; i++) {
          c.lineTo(x + i * width / (data.length - 1), y - Math.min(0, Math.max(-96, data[i])) * height / 96);
        }
        c.strokeStyle = hold ? '#7189dc' : blue;
        c.lineWidth = hold ? 1 : 1.6;
        if (hold) c.setLineDash([2, 3]);
        c.stroke();
        if (hold) c.setLineDash([]);
        else {
          c.lineTo(x + width, y + height);
          c.lineTo(x, y + height);
          c.fillStyle = gradient;
          c.fill();
        }
      };
      if (frame.hold) trace(frame.hold, true);
      trace(frame.spectrum, false);
    } else if (id === 'spread' && frame.spread) {
      const dx = width / frame.spread.length;
      c.fillStyle = blue;
      for (let i = 0; i < frame.spread.length; i++) {
        c.fillRect(x + (i + 0.15) * dx, y + height, dx * 0.7, -height * frame.spread[i]);
      }
    } else if (id === 'history' && frame.loudness?.history) {
      const { history, blocks } = frame.loudness;
      const count = range.seconds * 10;
      for (let line = 0; line <= 1; line++) {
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
        c.strokeStyle = line ? blue : '#788fe0';
        c.lineWidth = line ? 2 : 1.4;
        c.stroke();
      }
    } else if (id === 'waveform' && frame.wave) {
      const { values, head } = frame.wave;
      const count = frame.mono ? 1 : 2;
      c.fillStyle = blue;
      const dx = width / WAVE_COLUMNS;
      for (let channel = 0; channel < count; channel++) {
        const cy = y + (channel + 0.5) * height / count;
        const radius = waveRadius(height, count);
        for (let i = 0; i < WAVE_COLUMNS; i++) {
          const j = 4 * ((head + i) % WAVE_COLUMNS) + 2 * channel;
          const min = Math.max(-1, Math.min(1, values[j]));
          const max = Math.max(-1, Math.min(1, values[j + 1]));
          c.fillRect(x + dx * i, cy - radius * max, Math.max(dx, 1), Math.max(0.8, radius * (max - min)));
        }
      }
    } else if (id === 'waterfall') waterfall.draw(c, x, y, width, height);
    c.restore();
  };
}
