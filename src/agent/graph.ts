import type { PcmAudio } from '../lib/dsp/pcm';
import type { SelectionArea } from '../store';
import { frequencyToNormalized, normalizedToFrequency } from '../lib/spectrogramView';
import type { Args } from './catalog';
import { resolve } from './session';
import { media } from './resources';
import { interval, targetRegions } from './media';
import { WINDOW_SIZE } from '../lib/dsp/kernel';
import { planes, waveform, spectrogram } from './plots';
import { check, type Job } from './jobs';

type Ctx = CanvasRenderingContext2D;
const paper = '#faf9f6',
  ink = '#21242c',
  blue = '#002fa7',
  orange = '#c34420';
function line(ctx: Ctx, x: number, y: number, right: number, bottom: number, color: string) {
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(right, bottom);
  ctx.strokeStyle = color;
  ctx.stroke();
}
// Tick positions use source time, so the grid stays fixed during a pan.
function ticks(start: number, end: number, width: number) {
  const step = (end - start) / Math.max(2, Math.floor(width / 98));
  const magnitude = 10 ** Math.floor(Math.log10(step));
  const unit = [1, 2, 2.5, 5, 10].find((v) => v * magnitude >= step) * magnitude;
  const out = [start];
  for (let n = Math.ceil(start / unit); n * unit < end; n++) {
    const x = ((n * unit - start) / (end - start)) * width;
    if (x >= 95 && x <= width - 95) out.push(n * unit);
  }
  return [...out, end];
}
function legend(ctx: Ctx, right: number, scale: string, floor: number, peak: number) {
  ctx.textAlign = 'right';
  ctx.fillText(peak + ' dBFS', right, 16);
  const x = right - ctx.measureText(peak + ' dBFS').width - 85;
  const gradient = ctx.createLinearGradient(x, 0, x + 78, 0);
  gradient.addColorStop(0, '#f9f8f5');
  gradient.addColorStop(1, blue);
  ctx.fillStyle = gradient;
  ctx.fillRect(x, 11, 78, 10);
  ctx.strokeStyle = '#30344644';
  ctx.strokeRect(x + 0.5, 11.5, 77, 9);
  ctx.fillStyle = ink;
  ctx.fillText(scale + '  ·  ' + floor, x - 7, 16);
}

function outline(
  ctx: Ctx,
  r: SelectionArea,
  x: (v: number) => number,
  y: (v: number) => number,
  wave: boolean,
  height: number,
) {
  const path = r.points;
  let left = Math.min(r.startX, r.endX),
    right = Math.max(r.startX, r.endX);
  if (path)
    for (const p of path) {
      left = Math.min(left, p.x);
      right = Math.max(right, p.x);
    }
  if (r.type === 'frequency') {
    left = 0;
    right = 1;
  }
  if (r.type === 'brush') {
    const rx = (r.brushSizeXNorm ?? 0) * 0.5;
    left -= rx;
    right += rx;
    if (!wave && path?.length) {
      const ry = (r.brushSizeYNorm ?? 0) * 0.5;
      const sizeX = Math.max(1.5, x(rx) - x(0));
      const sizeY = Math.max(1.5, (y(path[0].y + ry) - y(path[0].y - ry)) * 0.5);
      ctx.save();
      ctx.scale(sizeX, sizeY);
      ctx.beginPath();
      ctx.moveTo(x(path[0].x) / sizeX, y(path[0].y) / sizeY);
      for (const p of path) ctx.lineTo(x(p.x) / sizeX, y(p.y) / sizeY);
      ctx.lineWidth = 2;
      ctx.lineJoin = ctx.lineCap = 'round';
      ctx.strokeStyle = 'rgba(0,138,111,.4)';
      ctx.stroke();
      ctx.restore();
    }
  }
  ctx.beginPath();
  if (wave || !path?.length) {
    const full = wave || r.type === 'time';
    const a = full ? 0 : y(r.startY),
      b = full ? height : y(r.endY);
    ctx.rect(x(left), a, x(right) - x(left), b - a);
  } else {
    ctx.moveTo(x(path[0].x), y(path[0].y));
    for (const p of path) ctx.lineTo(x(p.x), y(p.y));
    if (r.type === 'lasso') ctx.closePath();
  }
  ctx.save();
  ctx.lineJoin = ctx.lineCap = 'round';
  ctx.lineWidth = 3;
  ctx.strokeStyle = 'rgba(255,255,255,.95)';
  ctx.stroke();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = '#007c62';
  ctx.stroke();
  ctx.restore();
}
function drawWave(ctx: Ctx, low: Float32Array, high: Float32Array, amp: number, h: number) {
  const y = (v: number) => Math.round(((1 - v / amp) * h) / 2);
  ctx.fillStyle = orange;
  for (let i = 0; i < low.length; i++) {
    const clipped = low[i] < -amp || high[i] > amp;
    if (clipped) ctx.fillStyle = '#901d42';
    ctx.fillRect(i, y(high[i]), 1, Math.max(1, y(low[i]) - y(high[i]) + 1));
    if (clipped) ctx.fillStyle = orange;
  }
  // At sample zoom the min/max are identical. Connect sparse points.
  if (low.length > 1) {
    ctx.beginPath();
    for (let i = 0; i < low.length; i++) ctx.lineTo(i + 0.5, y((high[i] + low[i]) / 2) + 0.5);
    ctx.strokeStyle = orange;
    ctx.stroke();
  }
}
function drawSpectrum(ctx: Ctx, values: Float32Array, width: number, height: number, min: number, max: number) {
  const image = ctx.createImageData(width, height);
  const rgba = image.data;
  for (let i = 0; i < values.length; i++) {
    const t = Math.max(0, Math.min(1, (values[i] - min) / (max - min)));
    rgba[4 * i] = 249 * (1 - t);
    rgba[4 * i + 1] = 248 - 201 * t;
    rgba[4 * i + 2] = 245 - 78 * t;
    rgba[4 * i + 3] = 255;
  }
  ctx.putImageData(image, ctx.getTransform().e, ctx.getTransform().f);
}
export async function graph(args: Args<'graph'>, job: Job) {
  const target = resolve(args);
  const { audio, info } = target;
  const graph = await graphPcm(
    audio.audioBuffer,
    args,
    job,
    target.item.label,
    info.version,
    0,
    info.operation,
    args.selections ? targetRegions(target) : [],
  );
  return { ...info, ...graph };
}
export async function graphPcm(
  pcm: PcmAudio,
  args: Pick<
    Args<'graph'>,
    | 'view'
    | 'channel'
    | 'width'
    | 'height'
    | 'scale'
    | 'low'
    | 'high'
    | 'peakDb'
    | 'floorDb'
    | 'inline'
    | 'start'
    | 'end'
  >,
  job: Job,
  label: string,
  version: string,
  offset = 0,
  operation?: string,
  shown: SelectionArea[] = [],
) {
  const range = interval(pcm, args);
  const { view, width, height, scale, channel, low, high = pcm.sampleRate / 2, peakDb, floorDb } = args;
  check(low < high && high <= pcm.sampleRate / 2, 'Choose a frequency band within 0 Hz and Nyquist.');
  const top = frequencyToNormalized(high, pcm.sampleRate, scale),
    bottom = frequencyToNormalized(low, pcm.sampleRate, scale);
  const hz = (p: number) => normalizedToFrequency(top + p * (bottom - top), pcm.sampleRate, scale);
  const amp = 10 ** (peakDb / 20);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { alpha: false });
  check(ctx, '2D drawing is unavailable. Use samples.', 'UNSUPPORTED');
  const left = 66,
    w = width - left - 16;
  const channels = planes(pcm, channel);
  const layers = view === 'both' ? ['waveform', 'spectrogram'] : [view];
  const count = channels.length * layers.length,
    gap = 8;
  const rowHeight = Math.floor((height - 60 - gap * (count - 1)) / count);
  const times = ticks(range.start, range.end, w);
  const xTime = (sec: number) => ((sec - range.start) / (range.end - range.start)) * w;
  const peaks = view === 'spectrogram' ? null : await waveform(pcm, range, channel, w, job);
  ctx.fillStyle = paper;
  ctx.fillRect(0, 0, width, height);
  ctx.font = 'bold 13px system-ui, sans-serif';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = blue;
  ctx.fillText('Xpectrum', 12, 16);
  ctx.font = '12px system-ui, sans-serif';
  ctx.fillStyle = ink;
  const title =
    label.slice(0, 32) +
    '  ·  ' +
    version +
    (width >= 620 && operation ? ' / ' + operation : '') +
    '  ·  ' +
    pcm.sampleRate / 1000 +
    ' kHz';
  ctx.fillText(title, 97, 16);
  if (width >= 520) {
    ctx.textAlign = 'right';
    if (view === 'waveform') ctx.fillText('Amplitude  ±' + Number(amp.toFixed(2)), width - 16, 16);
    else legend(ctx, width - 16, scale, floorDb, peakDb);
  }
  const xAt = (v: number) => xTime(v * pcm.duration);
  const yAt = (v: number) =>
    ((frequencyToNormalized(normalizedToFrequency(v, pcm.sampleRate), pcm.sampleRate, scale) - top) / (bottom - top)) *
    rowHeight;
  let i = 0;
  for (const [c, { index, label }] of channels.entries())
    for (const layer of layers) {
      const wave = layer === 'waveform';
      const y = 32 + i * (rowHeight + gap);
      ctx.save();
      ctx.translate(left, y);
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, w, rowHeight);
      ctx.clip();
      if (wave) {
        ctx.fillStyle = '#f5f1ec';
        ctx.fillRect(0, 0, w, rowHeight);
        line(ctx, 0, rowHeight / 2, w, rowHeight / 2, '#a79690');
        drawWave(ctx, peaks[c].min, peaks[c].max, amp, rowHeight);
      } else {
        const values = await spectrogram(pcm, range, channel, index, w, rowHeight, hz, job);
        drawSpectrum(ctx, values, w, rowHeight, floorDb, peakDb);
      }
      for (const t of times.slice(1, -1)) {
        const x = Math.round(xTime(t)) + 0.5;
        line(ctx, x, 0, x, rowHeight, 'rgba(20,26,44,.16)');
      }
      for (const r of shown) {
        if (index < 0 || !r.channels || r.channels === 'all' || r.channels.includes(index))
          outline(ctx, r, xAt, yAt, wave, rowHeight);
      }
      ctx.restore();
      ctx.strokeStyle = '#22253033';
      ctx.strokeRect(0.5, 0.5, w, rowHeight);
      ctx.font = 'bold 11px system-ui, sans-serif';
      ctx.textAlign = 'left';
      ctx.fillStyle = wave ? orange : blue;
      ctx.fillText(label, -left + 4, rowHeight / 2, 26);
      ctx.font = '10px monospace';
      ctx.textAlign = 'right';
      ctx.fillStyle = ink;
      const n = wave ? 2 : Math.max(1, Math.min(8, Math.floor(rowHeight / 27)));
      for (let j = 0; j <= n; j++) {
        if (wave && rowHeight < 55 && j === 1) continue;
        const f = hz(j / n);
        const tick = wave
          ? Number(((1 - (2 * j) / n) * amp).toFixed(2)).toString()
          : f >= 1000 && high - low >= 100
            ? Number((f / 1000).toFixed(2)) + 'k'
            : Math.round(f) + ' Hz';
        const ty = (j / n) * rowHeight;
        ctx.fillText(tick, -5, Math.min(rowHeight - 5, Math.max(5, ty)), 41);
        if (j && j < n && !wave) line(ctx, 0, ty, w, ty, '#30344625');
      }
      ctx.restore();
      job.update(++i / count);
    }
  ctx.font = '11px monospace';
  ctx.fillStyle = ink;
  const digits = Math.max(2, Math.min(6, Math.ceil(-Math.log10((range.end - range.start) / times.length)) + 2));
  for (const [index, time] of times.entries()) {
    ctx.textAlign = index === 0 ? 'left' : index === times.length - 1 ? 'right' : 'center';
    ctx.fillText(Number((time + offset).toFixed(digits)) + ' s', left + xTime(time), height - 13, 94);
  }
  job.signal.throwIfAborted();
  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(Error('Could not encode graph.'))), 'image/png'),
  );
  canvas.width = canvas.height = 0;
  return {
    start: offset + range.start,
    end: offset + range.end,
    width,
    height,
    view,
    channel,
    peakDb,
    ...(view !== 'waveform' && { low, high, scale, floorDb, fftSize: WINDOW_SIZE }),
    ...(await media(blob, version + '-' + view + '.png', args.inline, job.signal)),
  };
}
