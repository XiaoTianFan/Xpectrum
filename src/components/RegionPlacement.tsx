import { useLayoutEffect, useMemo, useRef } from 'react';
import { ArrowLeftToLine, ArrowRightToLine, Copy, Crosshair, Move, MoveHorizontal, X } from 'lucide-react';
import { type AudioHistoryState, useAppStore } from '../store';
import { beginPlacement, cancelPlacement, commitPlacement, jump, usePlacement } from '../lib/placement';
import { extent, shiftedY, type Region, type Placement } from '../lib/dsp/region';
import { BINS } from '../lib/dsp/kernel';
import { fillMask, melMap } from '../lib/dsp/mask';
import { createSpectrogramRenderer } from '../lib/spectrogramRenderer';
import {
  getViewSpan,
  isSpectrogramViewZoomed,
  normalizedToFrequency,
  frequencyToNormalized,
} from '../lib/spectrogramView';
import { waveformY } from '../lib/analysis/levelOverlay';
import { peakColumns } from '../lib/analysis/waveform';
import { layerOpacity, type PlotProps } from './EditorLayers';
import './regionPlacement.css';

export function PickRegion({ compact = false }: { compact?: boolean }) {
  const mode = usePlacement((s) => s.draft?.mode);
  const disabled = useAppStore((s) => s.isProcessing || !s.selections.length);
  const choices = (
    <div className="region-pick" data-compact={compact} role="group" aria-label="Selection placement">
      {(['copy', 'move'] as const).map((action) => {
        const copy = action === 'copy';
        const Icon = copy ? Copy : Move;
        const name = copy ? 'Copy' : 'Move';
        return (
          <button
            key={action}
            aria-label={name}
            aria-pressed={mode === action}
            disabled={disabled}
            title={copy ? 'Keep the original (Ctrl/⌘ C)' : 'Clear the source on placement (Ctrl/⌘ X)'}
            aria-keyshortcuts={copy ? 'Control+c Meta+c' : 'Control+x Meta+x'}
            onClick={() => {
              if (mode === action) cancelPlacement();
              else beginPlacement(action);
            }}
          >
            <Icon size={16} />
            {!compact && name}
          </button>
        );
      })}
    </div>
  );
  return compact ? (
    choices
  ) : (
    <div className="region-panel">
      <div className="fx-label">Place selection</div>
      {choices}
      <p>
        {mode
          ? 'Paste (Enter) mixes the audio. Replace (Shift + Enter) overwrites the destination shape.'
          : 'Copy keeps the original. Move leaves a gap.'}
      </p>
    </div>
  );
}

function description(p: Placement) {
  const { clip, bins } = p;
  const { start, before, after } = extent(p);
  const rate = clip.audio.sampleRate;
  const time =
    before || after
      ? '+' + ((before || after) / rate).toFixed(3) + ' s ' + (before ? 'before' : 'after')
      : (start / rate).toFixed(3) + ' s';
  const band = bins ? ' · ' + (bins > 0 ? '+' : '') + Math.round(bins * clip.step) + ' Hz' : '';
  return time + band;
}

export function PlacementBar({ mobile = false }: { mobile?: boolean }) {
  const p = usePlacement((s) => s.draft);
  const zoomed = useAppStore((s) => isSpectrogramViewZoomed(s.spectrogramView));
  if (!p) return null;
  const moved = !!(p.offset || p.bins);
  return (
    <div
      className={'region-bar ' + (mobile ? 'region-mobile' : 'region-desktop')}
      role="group"
      aria-label="Place region"
    >
      <div className="region-location">
        <strong>{p.mode === 'move' ? 'Move' : 'Copy'}</strong>
        {zoomed && (
          <button className="region-fit" onClick={useAppStore.getState().resetSpectrogramView} aria-label="Reset zoom">
            Fit
          </button>
        )}
        <output>
          {moved ? description(p) : p.clip.full ? 'Drag along the timeline' : 'Drag in time or frequency'}
        </output>
      </div>
      <div className="region-actions">
        <button aria-label="Before start" title="Place before start (Home)" onClick={() => jump('before')}>
          <ArrowLeftToLine />
        </button>
        <button aria-label="At playhead" title="Start at playhead" onClick={() => jump('cursor')}>
          <Crosshair />
        </button>
        <button aria-label="After end" title="Place after end (End)" onClick={() => jump('after')}>
          <ArrowRightToLine />
        </button>
        <button
          className="region-confirm primary"
          disabled={!moved}
          title="Mix with the destination (Enter)"
          aria-keyshortcuts="Enter Control+v Meta+v"
          onClick={() => void commitPlacement('paste')}
        >
          Paste
        </button>
        <button
          className="region-confirm"
          disabled={!moved}
          title="Overwrite the destination shape (Shift+Enter)"
          aria-keyshortcuts="Shift+Enter Control+Shift+v Meta+Shift+v"
          onClick={() => void commitPlacement('replace')}
        >
          Replace
        </button>
        <button aria-label="Cancel placement" title="Cancel (Esc)" onClick={cancelPlacement}>
          <X />
        </button>
      </div>
    </div>
  );
}

// Cache a bounded snapshot of the actual selected material. Horizontal
// dragging translates the canvas without rerunning the mask or any FFT.
function snapshot(clip: Region, source: AudioHistoryState, blend: number, width: number, height: number, range: number) {
  const { audio, spans, start, end, shapes, inverted, full } = clip;
  const view = { startX: start / audio.length, endX: end / audio.length };
  const canvas = document.createElement('canvas');
  const w = (canvas.width = Math.min(1800, Math.max(48, Math.round((width * (end - start)) / audio.length))));
  const pane = Math.min(768, Math.max(128, Math.round(height / source.channels)));
  const h = (canvas.height = pane * source.channels);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  const { spectrum, wave } = layerOpacity(blend);
  if (spectrum) createSpectrogramRenderer(canvas, true).render(source.spectrogram, view);
  ctx.fillStyle = '#f2f0ed';
  ctx.globalAlpha = 1 - spectrum;
  ctx.fillRect(0, 0, w, h);
  if (wave && full) {
    ctx.fillStyle = '#ad3518';
    ctx.globalAlpha = wave;
    for (const { channel, x, lows, highs } of peakColumns(audio, view, w)) {
      const y = (v: number) => (channel + waveformY(v, range)) * pane;
      for (let i = 0; i < lows.length; i++) ctx.fillRect(x + i, y(highs[i]), 1, Math.max(1, y(lows[i]) - y(highs[i])));
    }
  }
  ctx.globalAlpha = 0.32;
  ctx.fillStyle = '#00d4a6';
  ctx.fillRect(0, 0, w, h);
  const image = ctx.getImageData(0, 0, w, h);
  const coverage = new Uint8Array(w * pane);
  if (full) {
    for (const span of spans) {
      const left = Math.floor(((span.start - start) * w) / (end - start));
      const right = Math.ceil(((span.end - start) * w) / (end - start));
      for (let row = 0; row < pane; row++) coverage.fill(255, row * w + left, row * w + right);
    }
  } else {
    const frames = Math.max(w, Math.round((w * audio.length) / (end - start)));
    const from = Math.min(frames - w, Math.round(view.startX * frames));
    const weights = new Uint8Array(w * BINS);
    const { rows, bins } = melMap(audio.sampleRate, pane);
    fillMask(shapes, from, w, frames, rows, weights);
    for (let row = 0; row < pane; row++)
      for (let col = 0; col < w; col++) {
        const v = weights[col * BINS + bins[row]];
        coverage[row * w + col] = inverted ? 255 - v : v;
      }
  }
  const pixels = image.data;
  for (let i = 0; i < w * h; i++) {
    const k = i % coverage.length;
    pixels[4 * i + 3] = coverage[k];
    if (
      coverage[k] &&
      (k % w === 0 || k % w === w - 1 || !coverage[k - 1] || !coverage[k + 1] || !coverage[k + w] || !coverage[k - w])
    ) {
      pixels[4 * i] = 0;
      pixels[4 * i + 1] = 93;
      pixels[4 * i + 2] = 73;
    }
  }
  ctx.putImageData(image, 0, 0);
  return canvas;
}

export function RegionGhost({ audio, size, view, range }: PlotProps & { range: number }) {
  const p = usePlacement((s) => s.draft);
  const blend = useAppStore((s) => s.blend);
  const ref = useRef<HTMLCanvasElement>(null);
  const clip = p?.clip;
  const bins = p?.bins;
  const span = getViewSpan(view);
  const stamp = useMemo(
    () => clip && snapshot(clip, audio, blend, size.width / span, size.height, range),
    [clip, audio, blend, size.width, size.height, span, range],
  );
  useLayoutEffect(() => {
    if (!stamp || !ref.current) return;
    const dest = ref.current;
    const w = (dest.width = stamp.width);
    const h = (dest.height = stamp.height);
    const ctx = dest.getContext('2d');
    if (!ctx) return;
    if (!bins) return ctx.drawImage(stamp, 0, 0);
    // A fixed Hz shift changes shape on the editor's nonlinear mel axis.
    const rate = audio.sampleRate;
    const pane = h / audio.channels;
    for (let i = 0; i < pane; i++) {
      const hz = normalizedToFrequency((i + 0.5) / pane, rate) - bins * clip.step;
      if (hz < 0 || hz >= rate / 2) continue;
      const row = Math.floor(frequencyToNormalized(hz, rate) * pane);
      for (let c = 0; c < audio.channels; c++) ctx.drawImage(stamp, 0, c * pane + row, w, 1, 0, c * pane + i, w, 1);
    }
  }, [stamp, bins, audio, clip]);
  if (!p) return null;
  const x = ((clip.start + p.offset) / clip.audio.length - view.startX) / span;
  const width = (clip.end - clip.start) / clip.audio.length / span;
  const y = (shiftedY(p, clip.top) + shiftedY(p, clip.bottom)) / 2;
  const Grip = clip.full ? MoveHorizontal : Move;
  return (
    <div className="region-ghost" aria-hidden="true" style={{ left: x * 100 + '%', width: width * 100 + '%' }}>
      <canvas ref={ref} />
      {Array.from({ length: audio.channels }, (_, c) => (
        <span key={c} style={{ top: (100 * (c + y)) / audio.channels + '%' }}>
          <Grip size={16} />
        </span>
      ))}
    </div>
  );
}
