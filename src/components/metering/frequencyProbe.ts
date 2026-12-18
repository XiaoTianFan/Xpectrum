import { type MeterId, SPECTRUM_BINS } from '../../lib/metering/catalog';
import type { Settings } from '../../lib/metering/settings';
import { frequencyScale } from '../../lib/metering/frequency';
import type { Readings } from '../../lib/metering/analyzer';
import { blue, type Brush, label, line, portrait } from './instruments';

export function plotWidth(id: MeterId, w: number) {
  const x = id === 'spread' || id === 'correlation' ? 36 : id === 'waveform' ? 46 : 48;
  return { x, width: w - x - 20 };
}

export function probeCount(id: MeterId, s: Settings) {
  if (id === 'spectrum') return SPECTRUM_BINS;
  if (id === 'spread') return s.spread.bands;
  if (id === 'correlation' && s.correlation.mode === 'bands') return s.correlation.bands;
  return 0;
}

// A touch tap shows a temporary value. Do not capture the pointer or prevent
// the browser's vertical scroll, even when dragging across a narrow plot.
export function observeProbe(el: HTMLCanvasElement, id: MeterId, count: number, update: (i?: number) => void) {
  if (!count) return;
  let index: number | undefined, timer = 0;
  const select = (next?: number) => {
    clearTimeout(timer);
    if (index === next) return;
    index = next;
    update(index);
  };
  const show = (e: PointerEvent) => {
    if (!e.isPrimary) return;
    const rect = el.getBoundingClientRect();
    const { x, width } = plotWidth(id, rect.width);
    const t = id === 'spread' && portrait(rect.width, rect.height)
      ? 1 - (e.clientY - rect.top - 11) / (rect.height - 42) : (e.clientX - rect.left - x) / width;
    select(t >= 0 && t <= 1 ? Math.min(count - 1, Math.floor(t * count)) : undefined);
  };
  const hide = () => select();
  const leave = (e: PointerEvent) => {
    if (e.pointerType === 'mouse') hide();
    else {
      clearTimeout(timer);
      timer = window.setTimeout(hide, 2400);
    }
  };
  const release = (e: PointerEvent) => { if (e.pointerType !== 'mouse') leave(e); };
  const key = (e: KeyboardEvent) => {
    if (e.key === 'Escape') return hide();
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    const step = e.shiftKey ? 10 : 1;
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? count - 1 :
      e.key === 'ArrowRight' || e.key === 'ArrowUp' ? (index ?? -1) + step : (index ?? count) - step;
    select(Math.min(count - 1, Math.max(0, next)));
  };
  el.addEventListener('pointerdown', show);
  el.addEventListener('pointermove', show);
  el.addEventListener('pointerup', release);
  el.addEventListener('pointerleave', leave);
  el.addEventListener('pointercancel', hide);
  el.addEventListener('keydown', key);
  el.addEventListener('blur', hide);
  return () => {
    clearTimeout(timer);
    el.removeEventListener('pointerdown', show);
    el.removeEventListener('pointermove', show);
    el.removeEventListener('pointerup', release);
    el.removeEventListener('pointerleave', leave);
    el.removeEventListener('pointercancel', hide);
    el.removeEventListener('keydown', key);
    el.removeEventListener('blur', hide);
  };
}

export function drawProbe(c: Brush, id: MeterId, index: number, frame: Readings, settings: Settings,
  x: number, y: number, width: number, height: number, rate = frame.rate, vertical = false) {
  const values = id === 'correlation' ? frame.bandCorrelation : id === 'spread' ? frame.spread : frame.spectrum;
  if (!values) return;
  const { frequency } = frequencyScale(rate, id === 'spectrum' ? settings.spectrum : undefined);
  const n = values.length, value = values[index], ratio = (index + 0.5) / n;
  const center = frequency(ratio);
  const hz = id === 'spectrum' ? center.toFixed(center < 100 ? 1 : 0) :
    Math.round(frequency(index / n)) + '–' + Math.round(frequency((index + 1) / n));
  const format = (v: number) => !Number.isFinite(v) ? 'No signal' : id === 'spectrum' ? v.toFixed(1) + ' dBFS' :
    id === 'spread' ? (v * 100).toFixed(1) + '%' : (v > 0 ? '+' : '') + v.toFixed(2);
  const average = (f: Readings, i: number) => {
    if (id !== 'spectrum' && id !== 'spread' && id !== 'correlation' || settings[id].cumulative !== 'on') return '';
    const data = id === 'spread' ? f.meanSpread : id === 'spectrum' ? f.meanSpectrum : f.meanBands;
    return data ? ' · Avg ' + format(data[i]) : '';
  };
  const text = hz + ' Hz · ' + format(value);
  const extra = average(frame, index);
  const px = x + (vertical ? .5 : ratio) * width;
  const cursor = () => {
    if (vertical) {
      const py = y + (1 - ratio) * height;
      line(c, x, py, x + width, py, '#545d74');
    } else line(c, px, y, px, y + height, '#545d74');
  };
  const size = width < 230 ? 10 : 11;
  c.font = '600 ' + size + 'px Manrope, Arial, sans-serif';
  if (frame.comparison) {
    const rows = frame.comparison.map(({ reading, label: tag, color }) => {
      if (!reading) return { color, text: tag + '  Ended' };
      const scale = frequencyScale(reading.rate, id === 'spectrum' ? settings.spectrum : undefined);
      const bins = id === 'correlation' ? reading.bandCorrelation : id === 'spread' ? reading.spread : reading.spectrum;
      const k = Math.floor(scale.position(center) * n);
      return { color, text: tag + '  ' + (k >= 0 && k < n ? format(bins?.[k]) + average(reading, k) : '—') };
    });
    const labelWidth = Math.min(width, Math.max(c.measureText(hz + ' Hz').width,
      ...rows.map(r => c.measureText(r.text).width)) + 18);
    const left = Math.max(x, Math.min(px - labelWidth / 2, x + width - labelWidth));
    const row = Math.min(18, (height - 4) / (rows.length + 1));
    cursor();
    c.fillStyle = '#fffffff2';
    c.fillRect(left, y, labelWidth, row * (rows.length + 1) + 4);
    c.strokeStyle = '#a7a29b';
    c.strokeRect(left, y, labelWidth, row * (rows.length + 1) + 4);
    label(c, hz + ' Hz', left + labelWidth / 2, y + row / 2 + 2, Math.min(size, row), '#333');
    rows.forEach(({ color, text }, i) => label(c, text, left + 8, y + row * (i + 1.5) + 2,
      Math.min(size, row), color, 'left', 700, labelWidth - 16));
    return hz + ' Hz · ' + rows.map(r => r.text).join(' · ');
  }
  const labelWidth = Math.min(width, Math.max(c.measureText(text).width, c.measureText(extra.slice(3)).width) + 18);
  const left = Math.max(x, Math.min(px - labelWidth / 2, x + width - labelWidth));
  cursor();
  c.fillStyle = '#142550';
  c.fillRect(left - 1, y - 1, labelWidth + 2, extra ? 40 : 24);
  c.fillStyle = blue;
  c.fillRect(left, y, labelWidth, extra ? 38 : 22);
  label(c, text, left + labelWidth / 2, y + 11, size, 'white', 'center', 600, labelWidth - 10);
  if (extra) label(c, extra.slice(3), left + labelWidth / 2, y + 27, size, 'white', 'center', 600, labelWidth - 10);
  return text + extra;
}
