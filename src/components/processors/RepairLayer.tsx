import { useEffect, useRef } from 'react';
import { useAppStore } from '../../store';
import type { PlotProps } from '../EditorLayers';
import { frequencyToNormalized } from '../../lib/spectrogramView';
import { drawPeakEdits } from './peakEdits';
import { fadeGain, type Fade } from '../../lib/processors/dynamics';
import type { BreathCut, Debreath } from '../../lib/processors/debreath';
import type { HumTrace } from '../../lib/processors/restore';
import { fadeSpans } from '../../lib/processors/localEdit';
import type { SelectionArea } from '../../store';

// Paint the actual sample boundaries, including the two linked ramps.
// A zoomed-out pixel retains the deepest cut that falls within its span.
function drawBreaths(
  ctx: CanvasRenderingContext2D,
  breaths: BreathCut[],
  opt: Debreath,
  { audio, view }: Omit<PlotProps, 'size'>,
  dpr: number,
) {
  const { width, height } = ctx.canvas;
  const pane = height / audio.channels;
  const first = view.startX * audio.audioBuffer.length;
  const step = (view.endX - view.startX) * audio.audioBuffer.length / width;
  const depth = opt.mode === 'gate' ? 1 : Math.min(1, opt.reduction / 24);
  ctx.fillStyle = '#008369';
  for (const { start, end, fade } of breaths) {
    const lo = Math.max(0, Math.floor((start - first) / step));
    const hi = Math.min(width, Math.ceil((end - first) / step));
    for (let x = lo; x < hi; x++) {
      const a = first + x * step;
      const ramp = Math.max(0, Math.min(1, (a + step - start) / fade, (end - a) / fade));
      const amount = fadeGain(ramp, 'smooth');
      ctx.globalAlpha = (0.1 + 0.28 * depth) * amount;
      ctx.fillRect(x, 0, 1, height);
      ctx.globalAlpha = 0.95;
      for (let c = 0; c < audio.channels; c++)
        ctx.fillRect(x, c * pane, 1, (2 + 13 * depth * amount) * dpr);
    }
  }
}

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
  inverted: boolean,
  { audio, view }: Omit<PlotProps, 'size'>,
  dpr: number,
) {
  const { width, height } = ctx.canvas;
  const pane = height / audio.channels;
  const scale = width / (view.endX - view.startX);
  const length = audio.audioBuffer.length;
  const color = '#007559';
  ctx.fillStyle = color;
  for (const { start, end } of fadeSpans({ selections, inverted }, length)) {
    const left = scale * (start / length - view.startX),
      right = scale * (end / length - view.startX);
    ctx.beginPath();
    for (let x = Math.max(0, Math.floor(left)); x <= Math.min(width, Math.ceil(right)); x++) {
      const u = Math.max(0, Math.min(1, (x - left) / (right - left)));
      const gain = fadeGain(effect.direction === 'in' ? u : 1 - u, effect.curve, effect.bend);
      ctx.globalAlpha = 0.32 * (1 - gain);
      ctx.fillRect(x, 0, 1, height);
    }
    for (let c = 0; c < audio.channels; c++) {
      ctx.moveTo(left, (c + (effect.direction === 'in' ? 0.96 : 0.04)) * pane);
      for (let i = 1; i <= 128; i++) {
        const gain = fadeGain(effect.direction === 'in' ? i / 128 : 1 - i / 128, effect.curve, effect.bend);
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

export function RepairLayer({ size, view, audio, range }: PlotProps & { range: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const monitor = useAppStore((s) => s.monitor);
  const wave = useAppStore((s) => s.blend > -100);
  const spectrum = useAppStore((s) => s.blend < 100);
  const selections = useAppStore((s) => (s.processorPanel === 'fade' ? s.selections : null));
  const inverted = useAppStore((s) => s.processorPanel === 'fade' && s.selectionInverted);
  const result =
    monitor?.kind === 'rendered' &&
    monitor.listen &&
    (monitor.trace || monitor.breaths || (monitor.hum && spectrum) || monitor.effect.kind === 'fade')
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
    if (result.breaths && effect.kind === 'debreath') return drawBreaths(ctx, result.breaths, effect, { audio, view }, dpr);
    if (result.hum && effect.kind === 'dehum') return drawHum(ctx, result.hum, effect.harmonics, { audio, view }, dpr);
    if (effect.kind === 'fade') return drawFade(ctx, effect, selections ?? [], inverted, { audio, view }, dpr);
    if (!trace) return;
    if (effect.kind === 'declip' || effect.kind === 'clipper') {
      if (result.removed && wave) return;
      return drawPeakEdits(ctx, audio.audioBuffer, result, view, dpr, range);
    }
    const pane = h / audio.channels;
    const start = (view.startX * audio.audioBuffer.length) / trace.step;
    const scale = ((view.endX - view.startX) * audio.audioBuffer.length) / trace.step / w;
    const clicks = effect.kind === 'declick';
    const center =
      effect.kind === 'deess' && spectrum
        ? pane * frequencyToNormalized(Math.min(effect.frequency, 0.45 * audio.sampleRate), audio.sampleRate)
        : null;
    const bassEdge = (effect.kind === 'deplosive' || effect.kind === 'dewind') && spectrum
      ? frequencyToNormalized(effect.frequency, audio.sampleRate) * pane : null;
    const color = clicks ? '#8f2188' : '#008369';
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
        if (bassEdge !== null) {
          ctx.globalAlpha = 0.35 + 0.49 * level;
          ctx.fillRect(x, c * pane + bassEdge, 1, pane - bassEdge);
        }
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
  }, [result, view, size, audio, wave, spectrum, selections, inverted, range]);
  if (!result) return null;
  const label = {
    systems: 'Speaker gain reduction',
    microphone: 'Microphone gain reduction',
    deess: 'Sibilance reduction',
    debreath: 'Breath reduction',
    deplosive: 'Plosive reduction',
    dewind: 'Wind reduction',
    dereverb: 'Late reflection reduction',
    declick: 'Repaired clicks',
    dehum: 'Tracked hum harmonics',
    clipper: 'Clipped peaks',
    declip: 'Restored peaks',
    fade: 'Fade envelope',
  }[result.effect.kind];
  return <canvas className="plot-layer gate-envelope" ref={ref} role="img" aria-label={label} />;
}
