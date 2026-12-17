import { type MeterId, SPECTRUM_BINS } from '../../lib/metering/catalog';
import type { Settings } from '../../lib/metering/settings';
import { frequencyScale } from '../../lib/metering/frequency';
import type { Readings } from '../../lib/metering/analyzer';
import { blue, type Brush, label, line } from './instruments';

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
    const t = (e.clientX - rect.left - x) / width;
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
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    const step = e.shiftKey ? 10 : 1;
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? count - 1 :
      e.key === 'ArrowRight' ? (index ?? -1) + step : (index ?? count) - step;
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
  x: number, y: number, width: number, height: number) {
  const values = id === 'correlation' ? frame.bandCorrelation : id === 'spread' ? frame.spread : frame.spectrum;
  if (!values) return;
  const { frequency } = frequencyScale(frame.rate, id === 'spectrum' ? settings.spectrum : undefined);
  const n = values.length, value = values[index], ratio = (index + 0.5) / n;
  const center = frequency(ratio);
  const hz = id === 'spectrum' ? center.toFixed(center < 100 ? 1 : 0) :
    Math.round(frequency(index / n)) + '–' + Math.round(frequency((index + 1) / n));
  const result = !Number.isFinite(value) ? 'No signal' : id === 'spectrum' ? value.toFixed(1) + ' dBFS' :
    id === 'spread' ? (value * 100).toFixed(1) + '%' : (value > 0 ? '+' : '') + value.toFixed(2);
  const text = hz + ' Hz · ' + result;
  const px = x + ratio * width;
  const size = width < 230 ? 10 : 11;
  c.font = '600 ' + size + 'px Manrope, Arial, sans-serif';
  const labelWidth = Math.min(width, c.measureText(text).width + 18);
  const left = Math.max(x, Math.min(px - labelWidth / 2, x + width - labelWidth));
  line(c, px, y, px, y + height, '#545d74');
  c.fillStyle = '#142550';
  c.fillRect(left - 1, y - 1, labelWidth + 2, 24);
  c.fillStyle = blue;
  c.fillRect(left, y, labelWidth, 22);
  label(c, text, left + labelWidth / 2, y + 11, size, 'white', 'center', 600);
  return text;
}
