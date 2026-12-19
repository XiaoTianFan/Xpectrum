import { useEffect, useRef } from 'react';
import { useAppStore } from '../../store';
import type { PlotProps } from '../EditorLayers';
import { frequencyToNormalized } from '../../lib/spectrogramView';
import { peakColumns } from '../../lib/analysis/waveform';
import { fadeGain, type Fade } from '../../lib/processors/dynamics';
import type { HumTrace } from '../../lib/processors/restore';
import { selectionSpans } from '../../lib/dsp/playbackLoop';
import type { SelectionArea } from '../../store';

function drawHum(
  ctx: CanvasRenderingContext2D,
  trace: HumTrace,
  harmonics: number,
  { audio, view }: Omit<PlotProps, 'size'>,
  dpr: number,
) {
  const { width, height } = ctx.canvas;
  const pane = height / audio.channels;
  const frames = trace.frequencies.length;
  const span = (view.endX - view.startX) * audio.audioBuffer.length;
  const start = view.startX * audio.audioBuffer.length;
  const step = span / width / trace.hop;
  // Interpolate the centres of the same analysis windows used by the DSP.
  // Paint both the instantaneous frequency and the amount actually removed.
  for (let c = 0; c < audio.channels; c++) {
    const floor = c * pane;
    const amplitudes = trace.removed[c];
    for (let x = 0; x < width; x++) {
      const at = start / trace.hop + x * step;
      const j = Math.min(frames - 1, Math.floor(at)),
        next = Math.min(frames - 1, j + 1);
      const t = at - j;
      const weight = (1 - Math.cos(Math.PI * t)) * 0.5;
      const fundamental = trace.frequencies[j] * (1 - weight) + trace.frequencies[next] * weight;
      for (let h = 0; h < harmonics; h++) {
        const hz = (h + 1) * fundamental;
        if (hz >= audio.sampleRate / 2) break;
        let amp = amplitudes[j * harmonics + h] * (1 - weight) + amplitudes[next * harmonics + h] * weight;
        for (let k = j + 1; k < Math.min(frames, at + step); k++) amp = Math.max(amp, amplitudes[k * harmonics + h]);
        if (amp < 1.6e-5) continue;
        const y = floor + frequencyToNormalized(hz, audio.sampleRate) * pane;
        const level = Math.min(1, Math.max(0, (20 * Math.log10(amp) + 96) / 72));
        ctx.globalAlpha = 0.3 + 0.68 * level;
        ctx.fillStyle = '#fff4cc';
        ctx.fillRect(x, y - 2 * dpr, 1, 4 * dpr);
        ctx.fillStyle = h === 0 ? '#a63c00' : '#cb6500';
        ctx.fillRect(x, y - dpr, 1, 2 * dpr);
      }
    }
  }
}

function drawFade(
  ctx: CanvasRenderingContext2D,
  effect: Fade,
  selections: SelectionArea[],
  { audio, view }: Omit<PlotProps, 'size'>,
  dpr: number,
) {
  const { width, height } = ctx.canvas;
  const pane = height / audio.channels;
  const scale = width / (view.endX - view.startX);
  const length = audio.audioBuffer.length;
  const color = '#007559';
  ctx.fillStyle = color;
  for (const { start, end } of selectionSpans(selections, length)) {
    const left = scale * (start / length - view.startX),
      right = scale * (end / length - view.startX);
    ctx.beginPath();
    for (let x = Math.max(0, Math.floor(left)); x <= Math.min(width, Math.ceil(right)); x++) {
      const u = Math.max(0, Math.min(1, (x - left) / (right - left)));
      const gain = fadeGain(effect.direction === 'in' ? u : 1 - u, effect.curve);
      ctx.globalAlpha = 0.32 * (1 - gain);
      ctx.fillRect(x, 0, 1, height);
    }
    for (let c = 0; c < audio.channels; c++) {
      ctx.moveTo(left, (c + (effect.direction === 'in' ? 0.96 : 0.04)) * pane);
      for (let i = 1; i <= 128; i++) {
        const gain = fadeGain(effect.direction === 'in' ? i / 128 : 1 - i / 128, effect.curve);
        ctx.lineTo(left + ((right - left) * i) / 128, (c + 0.96 - 0.92 * gain) * pane);
      }
    }
    ctx.globalAlpha = 0.9;
    ctx.lineWidth = 4 * dpr;
    ctx.strokeStyle = '#fff';
    ctx.stroke();
    ctx.lineWidth = 2 * dpr;
    ctx.strokeStyle = color;
    ctx.stroke();
  }
}

export function RepairLayer({ size, view, audio }: PlotProps) {
  const ref = useRef<HTMLCanvasElement>(null);
  const monitor = useAppStore((s) => s.monitor);
  const wave = useAppStore((s) => s.blend > -100);
  const spectrum = useAppStore((s) => s.blend < 100);
  const selections = useAppStore((s) => (s.processorPanel === 'fade' ? s.selections : null));
  const result =
    monitor?.kind === 'rendered' &&
    monitor.listen &&
    (monitor.trace || (monitor.hum && spectrum) || monitor.effect.kind === 'fade')
      ? monitor
      : null;
  useEffect(() => {
    if (!result || !size.width || !size.height) return;
    const { trace, effect } = result;
    const canvas = ref.current,
      dpr = Math.min(2, devicePixelRatio);
    const w = (canvas.width = Math.round(size.width * dpr));
    const h = (canvas.height = Math.round(size.height * dpr));
    const ctx = canvas.getContext('2d');
    if (result.hum && effect.kind === 'dehum') return drawHum(ctx, result.hum, effect.harmonics, { audio, view }, dpr);
    if (effect.kind === 'fade') return drawFade(ctx, effect, selections ?? [], { audio, view }, dpr);
    if (!trace) return;
    const pane = h / audio.channels;
    const start = (view.startX * audio.audioBuffer.length) / trace.step;
    const scale = ((view.endX - view.startX) * audio.audioBuffer.length) / trace.step / w;
    const clicks = effect.kind === 'declick';
    const center =
      effect.kind === 'deess' && spectrum
        ? pane * frequencyToNormalized(Math.min(effect.frequency, 0.45 * audio.sampleRate), audio.sampleRate)
        : null;
    const color = clicks
      ? '#8f2188'
      : effect.kind === 'deess'
        ? '#008369'
        : effect.kind === 'clipper'
          ? '#ca1643'
          : '#d44a0c';
    ctx.fillStyle = color;
    // A peak may be much shorter than one pixel. Keep the largest change
    // visible at each zoom level, separately for the two channel panes.
    for (let c = 0; c < audio.channels; c++) {
      const values = c === 1 && trace.right ? trace.right : trace.values;
      for (let x = 0; x < w; x++) {
        let amount = 0;
        for (let j = Math.floor(start + x * scale); j < Math.ceil(start + (x + 1) * scale); j++)
          amount = Math.max(amount, values[j] ?? 0);
        if (!amount) continue;
        const level = clicks
          ? Math.min(1, Math.max(0.2, 1 + Math.log10(amount) / 4))
          : Math.min(1, amount / trace.scale);
        ctx.globalAlpha = clicks ? 0.4 + 0.35 * level : 0.1 + 0.28 * level;
        ctx.fillRect(x, c * pane, clicks ? Math.ceil(1.5 * dpr) : 1, pane);
        if (center !== null) {
          ctx.globalAlpha = 0.32 + 0.56 * level;
          ctx.fillStyle = '#00af8a';
          ctx.fillRect(x, c * pane + center - pane * 0.06, 1, pane * 0.12);
          ctx.fillStyle = color;
        }
        ctx.globalAlpha = 0.95;
        ctx.fillRect(x, c * pane, clicks ? 3 * dpr : 1, (2 + 13 * level) * dpr);
      }
    }
    if (!wave || result.removed || (effect.kind !== 'clipper' && effect.kind !== 'declip')) return;
    const y = (amp: number, c: number) => (c + 0.5 - 0.47 * Math.max(-1, Math.min(1, amp))) * pane;
    if (effect.kind === 'clipper') {
      ctx.strokeStyle = color;
      ctx.globalAlpha = 0.7;
      ctx.lineWidth = dpr;
      ctx.setLineDash([5 * dpr, 4 * dpr]);
      ctx.beginPath();
      for (let c = 0; c < audio.channels; c++)
        for (const sign of [-1, 1]) {
          const at = y(sign * 10 ** (effect.ceiling / 20), c);
          ctx.moveTo(0, at);
          ctx.lineTo(w, at);
        }
      ctx.stroke();
    }
    // Paint the difference between dry and wet waveform extrema. Reuse
    // the editor's peak index and yield between batches on long tracks.
    const before = peakColumns(audio.audioBuffer, view, w);
    const after = peakColumns(result.buffer, view, w);
    const polarity = effect.kind === 'clipper' ? 1 : -1;
    ctx.globalAlpha = 1;
    let frame = 0;
    const draw = () => {
      const deadline = performance.now() + 4;
      do {
        const a = before.next(),
          b = after.next();
        if (a.done === true || b.done === true) return;
        const { channel, x, highs, lows } = a.value;
        for (let i = 0; i < highs.length; i++) {
          const mark = (original: number, processed: number) => {
            if ((Math.abs(original) - Math.abs(processed)) * polarity < 1e-7) return;
            const top = y(original, channel),
              bottom = y(processed, channel);
            ctx.fillRect(x + i, Math.min(top, bottom), 1, Math.max(2 * dpr, Math.abs(top - bottom)));
          };
          if (highs[i] > 0) mark(highs[i], b.value.highs[i]);
          if (lows[i] < 0) mark(lows[i], b.value.lows[i]);
        }
      } while (performance.now() < deadline);
      frame = requestAnimationFrame(draw);
    };
    draw();
    return () => cancelAnimationFrame(frame);
  }, [result, view, size, audio, wave, spectrum, selections]);
  if (!result) return null;
  const label = {
    deess: 'Sibilance reduction',
    declick: 'Repaired clicks',
    dehum: 'Tracked hum harmonics',
    clipper: 'Clipped peaks',
    declip: 'Restored peaks',
    fade: 'Fade envelope',
  }[result.effect.kind];
  return <canvas className="plot-layer gate-envelope" ref={ref} role="img" aria-label={label} />;
}
