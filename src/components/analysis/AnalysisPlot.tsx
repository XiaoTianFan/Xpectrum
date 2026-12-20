import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { X } from 'lucide-react';
import { useAppStore } from '../../store';
import { dimensions, features, frameAt, loudnessWindows, names, overlay, reading, tempoRanges, type Feature, type Result } from '../../lib/analysis/model';
import { useAnalysis } from '../../lib/analysis/session';
import { frequencyToNormalized, getViewSpan, worldXToDisplayX } from '../../lib/spectrogramView';
import { seekPlaybackToProgress } from '../../lib/useAudioPlayback';
import type { PlotProps } from '../EditorLayers';

// Separate static traces from the playhead. The curves are only repainted
// for view or data changes, never at the playback update rate.
function surface(canvas: HTMLCanvasElement, result: Result, view: PlotProps['view']) {
  const scale = Math.min(2, devicePixelRatio);
  const w = canvas.clientWidth, h = canvas.clientHeight;
  canvas.width = Math.max(1, Math.round(w*scale));
  canvas.height = Math.max(1, Math.round(h*scale));
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);
  const dt = result.hop / result.rate;
  const start = view.startX * result.duration;
  const pixels = w / (getViewSpan(view) * result.duration);
  const x = (i: number) => (i * dt - start) * pixels;
  const first = Math.max(0, Math.floor(start/dt)-1);
  const last = Math.min(result.frames, Math.ceil(view.endX * result.duration / dt)+1);
  return { w, h, ctx, x, first, last };
}

export function AnalysisPlot({ audio, view, size }: PlotProps) {
  const ref = useRef<HTMLCanvasElement>(null);
  const result = useAnalysis(audio.audioBuffer, s => s.result);
  const visible = useAnalysis(audio.audioBuffer, s => s.visible);
  useEffect(() => {
    if (!ref.current || !result || !visible.length) return;
    const { h, ctx, x, first, last } = surface(ref.current, result, view);
    const pane = h / audio.channels;
    for (const id of visible) {
      const series = result.series[id];
      const color = overlay(id);
      if (id === 'onsets') {
        ctx.beginPath();
        let prev = -10;
        for (let i = first; i < last; i++) {
          if (!series[i] || x(i) < prev + 3) continue;
          prev = x(i);
          ctx.moveTo(prev, 0); ctx.lineTo(prev,h);
        }
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.2;
        ctx.setLineDash([4,3]);
        ctx.stroke();
        ctx.setLineDash([]);
        continue;
      }
      ctx.lineJoin = ctx.lineCap = 'round';
      const tempo = id === 'tempo';
      const [min, max] = tempoRanges[result.options.tempoRange];
      const tempoY = (bpm: number) => h * (.1 + .8*(max-bpm)/(max-min));
      for (let c = 0; c < (tempo ? 1 : audio.channels); c++) {
        if (!tempo && result.options.input === (c === 0 ? 'right' : 'left')) continue;
        ctx.beginPath();
        let prev = 0, prevX = -10;
        for (let i = first; i < last; i++) {
          const value = series[i];
          if (!value) { prev = 0; continue; }
          const px = x(i);
          if (px < prevX + .65 && prev) continue;
          const y = tempo ? tempoY(value) : (c + frequencyToNormalized(value, audio.sampleRate)) * pane;
          if (!prev || (id === 'pitch' && Math.abs(Math.log2(value/prev)) > .2)) ctx.moveTo(px,y);
          else if (tempo && prev !== value) ctx.lineTo(px, tempoY(prev));
          ctx.lineTo(px,y);
          prev = value;
          prevX = px;
        }
        ctx.strokeStyle = '#ffffffcc';
        ctx.lineWidth = 3.5;
        ctx.stroke();
        ctx.strokeStyle = color;
        ctx.lineWidth = tempo ? 2.25 : id === 'pitch' ? 2 : 1.6;
        ctx.stroke();
      }
    }
  }, [audio, view, size, visible, result]);
  if (!result || !visible.length) return null;
  return <>
    <canvas ref={ref} className="plot-layer mir-curves" aria-hidden="true"/>
    <Legend result={result} visible={visible} />
    {visible.includes('tempo') && <div className="mir-bpm-axis" aria-hidden="true" style={{ color: overlay('tempo') }}>
      {tempoRanges[result.options.tempoRange].map((bpm, i) => <span key={bpm}
        style={{ top: i ? '10%' : '90%' }}>{bpm} BPM</span>)}
    </div>}
  </>;
}

function Legend({ result, visible }: { result: Result; visible: Feature[] }) {
  const frame = useAppStore(s => frameAt(result, s.playheadProgress * result.duration / 100));
  return <div className="mir-legend">
    {visible.map(id => <span key={id} className={id === 'tempo' ? 'mir-tempo' : undefined} style={{ color: overlay(id) }}>
      <i style={{ background: overlay(id) }}/>{id === 'pitch' ? 'Pitch' : id === 'rolloff' ? 'Roll-off' :
        id === 'onsets' ? 'Onsets' : id === 'tempo' ? 'Tempo' : 'Centroid'}
      {id !== 'onsets' && <b>{reading(result,id,frame)}</b>}
    </span>)}
  </div>;
}

export function AnalysisLane(props: PlotProps) {
  const { audio } = props;
  const [row, setRow] = useState(0);
  const result = useAnalysis(audio.audioBuffer, s => s.result);
  const lane = useAnalysis(audio.audioBuffer, s => s.lane);
  const toggle = useAnalysis(audio.audioBuffer, s => s.toggle);
  if (!result || !lane) return null;
  const rows = dimensions(lane);
  function inspect(e: PointerEvent<HTMLDivElement>) {
    if (rows === 1) return;
    const rect = e.currentTarget.getBoundingClientRect();
    setRow(Math.min(rows-1, Math.max(0, Math.floor((rect.bottom-e.clientY) * rows / rect.height))));
  }
  return <div className="mir-lane" onPointerMove={inspect} onPointerDown={inspect}>
    <Trace {...props} result={result} id={lane}/>
    <LaneCursor row={Math.min(row,rows-1)} result={result} id={lane} view={props.view}/>
    <button aria-label="Close detail lane" onClick={() => toggle(lane)}><X size={15}/></button>
  </div>;
}

function Trace({ result, id, view, size }: PlotProps & { result: Result; id: Feature }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const { w, h, ctx, x, first, last } = surface(canvas.current, result, view);
    const values = result.series[id], rows = dimensions(id);
    if (rows > 1) {
      // Reduce multiple frames into each pixel before painting. With
      // independent MFCC ranges the DC coefficient cannot obscure detail.
      const low = new Float32Array(rows).fill(Infinity), high = new Float32Array(rows).fill(-Infinity);
      for (let i = 0; i < values.length; i++) {
        const row = i % rows;
        low[row] = Math.min(low[row], values[i]);
        high[row] = Math.max(high[row], values[i]);
      }
      for (let i = first; i < last;) {
        const px = Math.floor(x(i));
        let end = i + 1;
        while (end < last && Math.floor(x(end)) === px) end++;
        for (let j = 0; j < rows; j++) {
          let sum = 0;
          for (let k = i; k < end; k++) sum += values[k*rows+j];
          const level = sum/(end-i);
          const alpha = id === 'chroma' ? level : id === 'mel' ? (level+90)/90 :
            (level-low[j]) / (high[j]-low[j] || 1);
          ctx.fillStyle = id === 'chroma' ? '#00755f' : '#002fa7';
          ctx.globalAlpha = Math.max(.025, Math.min(1,alpha));
          ctx.fillRect(px, h*(rows-1-j)/rows, Math.max(1,Math.ceil(x(end))-px), h/rows+.35);
        }
        i = end;
      }
    } else {
      let lo = Infinity, hi = -Infinity;
      for (const value of values) { lo = Math.min(lo,value); hi = Math.max(hi,value); }
      if (loudnessWindows[id]) { lo = -70; hi = Math.max(0,hi); }
      else if (id === 'rms' || id === 'peak') { lo = -90; hi = Math.max(0,hi); }
      else if (hi === lo) { lo--; hi++; }
      ctx.strokeStyle = '#002fa7';
      ctx.lineWidth = 1.5;
      ctx.fillStyle = '#002fa71c';
      // Keep the unmeasured lead-in and silent windows clear.
      for (let i = first; i < last;) {
        if (!Number.isFinite(values[i])) { i++; continue; }
        const start = x(i);
        ctx.beginPath();
        let y: number;
        do {
          y = h-4 - Math.max(0,(values[i]-lo)/(hi-lo))*(h-8);
          ctx.lineTo(x(i),y);
          i++;
        } while (i < last && Number.isFinite(values[i]));
        ctx.lineTo(x(i),y);
        ctx.stroke();
        ctx.lineTo(x(i),h); ctx.lineTo(start,h); ctx.closePath();
        ctx.fill();
      }
    }
  }, [result, id, view, size]);
  return <canvas ref={canvas} aria-label={features[id][0] + ' over time'} onClick={e => {
    const r = e.currentTarget.getBoundingClientRect();
    void seekPlaybackToProgress(100 * (view.startX + getViewSpan(view) * (e.clientX-r.left)/r.width));
  }}/>;
}

function LaneCursor({ id, result, view, row }: { row: number; id: Feature; result: Result; view: PlotProps['view'] }) {
  const x = useAppStore(s => s.playheadProgress/100);
  const frame = frameAt(result, x * result.duration);
  const rows = dimensions(id);
  const value = result.series[id][frame*rows + row];
  const number = id === 'chroma' ? names[row] : id === 'mel' ? 'Band ' + (row+1) : 'C' + row;
  return <>
    <span>{features[id][0]}{loudnessWindows[id] && ' · ' + loudnessWindows[id]} · {rows === 1 ? reading(result, id, frame) :
      number + ' · ' + value.toFixed(2) + (id === 'mel' ? ' dB' : '')}</span>
    {x >= view.startX && x <= view.endX &&
      <i className="editor-playhead" style={{ left: `min(${worldXToDisplayX(x, view) * 100}%, 100% - 1px)` }}/>}
  </>;
}
