import { parameterReset } from './parameterReset';
import { useEffect, useRef } from 'react';
import { AudioLines, ChartNoAxesColumn, Layers } from 'lucide-react';
import { useAppStore, type AudioHistoryState, type SelectionArea, type SpectrogramTimeView } from '../store';
import { BINS } from '../lib/dsp/kernel';
import { gainMask } from '../lib/dsp/feather';
import { melMap } from '../lib/dsp/mask';
import { waveformY } from '../lib/analysis/levelOverlay';
import { peakColumns } from '../lib/analysis/waveform';
import './editorLayers.css';

export type PlotProps = {
  audio: AudioHistoryState;
  view: SpectrogramTimeView;
  size: { width: number; height: number };
};

export const layerOpacity = (blend: number) => ({
  wave: Math.min(1, 1 + blend / 100),
  spectrum: Math.min(1, 1 - blend / 100),
});

export function LayerStrip() {
  const blend = useAppStore(s => s.blend);
  const set = useAppStore.getState().setBlend;
  const { wave, spectrum } = layerOpacity(blend);
  return <div className="layer-strip" role="group" aria-label="Editor layers">
    <button onClick={() => set(-100)} aria-label="Spectrogram only" title="Spectrogram only">
      <ChartNoAxesColumn size={16} />Spectrogram
    </button>
    <input type="range" min={-100} max={100} value={blend} aria-label="Spectrogram and waveform blend"
      aria-valuetext={Math.round(spectrum * 100) + '% spectrogram, ' + Math.round(wave * 100) + '% waveform'}
      onChange={e => set(e.target.valueAsNumber)} {...parameterReset(() => set(0))} />
    <button onClick={() => set(100)} aria-label="Waveform only" title="Waveform only">
      <AudioLines size={16} />Waveform
    </button>
    <button className="both" onClick={() => set(0)} aria-pressed={blend === 0}
      aria-label="Show both at full opacity" title="Show both at full opacity"><Layers size={15}/></button>
  </div>;
}

type WaveformProps = PlotProps & {
  range: number;
  color?: string;
  remap?: (x: number) => number;
  page?: { from: number; part: Float32Array[]; length: number };
};

export function Waveform({ audio, size, view, remap, page, range, color = '#d64221' }: WaveformProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const blend = useAppStore(s => s.blend);
  const visible = blend > -100;
  useEffect(() => {
    if (!visible || !size.width || !size.height) return;
    const el = canvas.current;
    const dpr = Math.min(devicePixelRatio, 2);
    const w = el.width = Math.round(size.width * dpr);
    const h = el.height = Math.round(size.height * dpr);
    const ctx = el.getContext('2d');
    const pane = h / audio.channels;
    ctx.fillStyle = color;
    ctx.strokeStyle = color;
    ctx.lineWidth = dpr;
    let frame = 0;
    const columns = peakColumns(audio.audioBuffer, view, w, remap, page);
    // At sample-level zoom connect successive samples instead of
    // drawing disconnected points. Wider views retain every peak.
    if (!page && !remap && audio.audioBuffer.length * (view.endX - view.startX) <= 2*w) {
      const start = view.startX * audio.audioBuffer.length;
      const step = (view.endX - view.startX) * audio.audioBuffer.length / w;
      const first = Math.max(0, Math.floor(start)-1);
      const count = Math.min(audio.audioBuffer.length - first, Math.ceil(step*w)+4);
      for (let c = 0; c < audio.channels; c++) {
        const samples = audio.audioBuffer.read(c, first, count);
        ctx.beginPath();
        for (let i = 0; i < count; i++)
          ctx.lineTo((first + i - start) / step, (c + waveformY(samples[i], range)) * pane);
        if (count === 1) ctx.lineTo(w, (c + waveformY(samples[0], range)) * pane);
        ctx.stroke();
      }
      return;
    }
    const draw = () => {
      const deadline = performance.now() + 7;
      for (;;) {
        const next = columns.next();
        if (next.done === true) break;
        const { channel, x, lows, highs } = next.value;
        const y = (v: number) => (channel + waveformY(v, range)) * pane;
        for (let i = 0; i < lows.length; i++) {
          const top = y(highs[i]);
          ctx.fillRect(x + i, top, 1, Math.max(dpr, y(lows[i]) - top));
        }
        if (performance.now() >= deadline) {
          frame = requestAnimationFrame(draw);
          return;
        }
      }
    };
    draw();
    return () => cancelAnimationFrame(frame);
  }, [visible, audio, size, view, remap, page, range, color]);
  return <canvas ref={canvas} aria-hidden="true" className="plot-layer waveform" style={{ opacity: layerOpacity(blend).wave }}/>;
}

// Render the same mask that the edit workers apply. Downsample only the
// time axis on long takes, preserving the fade's duration and FFT bin scale.
export function SelectionLayer({ audio, size, view, selections, preview }: PlotProps & {
  selections: SelectionArea[]; preview: boolean;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const inverted = useAppStore(s => s.selectionInverted);
  const hardness = useAppStore(s => s.hardness);
  useEffect(() => {
    if (!size.width || !size.height) return;
    const el = canvas.current;
    const span = view.endX - view.startX;
    const frames = Math.min(audio.frames, Math.ceil(size.width * 1.5 / span));
    const from = Math.floor(view.startX * frames);
    const count = Math.max(1, Math.ceil(view.endX * frames) - from);
    const height = Math.max(2, Math.round(size.height / audio.channels));
    el.width = count;
    el.height = height * audio.channels;
    const ctx = el.getContext('2d');
    const { rows, bins } = melMap(audio.sampleRate, height);
    const data = ctx.createImageData(count, height);
    const weights = new Uint8Array(count * BINS);
    gainMask(selections, from, count, frames, rows, weights, audio.sampleRate * frames / audio.frames,
      preview ? hardness : 100);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < count; x++) {
        const i = (y * count + x) * 4;
        const coverage = weights[x * BINS + bins[y]] / 255;
        const v = inverted ? 1 - coverage : coverage;
        data.data[i] = preview ? 255 : 0;
        data.data[i + 1] = preview ? 163 : 47;
        data.data[i + 2] = preview ? 0 : 167;
        data.data[i + 3] = v * (preview ? 145 : 52);
      }
    }
    for (let c = 0; c < audio.channels; c++) ctx.putImageData(data, 0, c * height);
    el.style.left = (from / frames - view.startX) / span * 100 + '%';
    el.style.width = count / frames / span * 100 + '%';
  }, [size, audio, view, selections, preview, hardness, inverted]);
  return <>
    <canvas className="plot-layer selection-map" ref={canvas} aria-hidden="true" />
    <div className="mask-key">{inverted && 'Inverted'}
      {preview && <><span/>Gain edges · {hardness}% hard</>}
    </div>
  </>;
}
