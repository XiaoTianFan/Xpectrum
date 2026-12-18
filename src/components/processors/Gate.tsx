import { parameterReset } from '../parameterReset';
import { useEffect, useMemo, useRef, useState } from 'react';
import { create } from 'zustand';
import { EyeOff } from 'lucide-react';
import { useAppStore } from '../../store';
import { defaultGate, gateDetector, gateTrace, type Detector, type GateTrace, type NoiseGate } from '../../lib/processors/gate';
import type { PcmAudio } from '../../lib/dsp/pcm';
import type { PlotProps } from '../EditorLayers';
import { Slider, PlayheadReduction } from './Controls';

const useOverlay = create<{ audio: PcmAudio; trace: GateTrace }>(() => ({ audio: null, trace: null }));

export function GateControls({ audio, gate, close }: { audio: PcmAudio; gate: NoiseGate; close: () => void }) {
  const [detected, setDetected] = useState<{ audio: PcmAudio; detector: Detector }>(null);
  const [error, setError] = useState(false);
  const show = useAppStore(s => s.gatePreview);
  const { setEffect, setGatePreview } = useAppStore.getState();
  const update = (patch: Partial<NoiseGate>) => {
    setEffect({ ...gate, ...patch });
    setGatePreview(true);
  };
  useEffect(() => {
    const controller = new AbortController();
    setError(false);
    gateDetector(audio, controller.signal).then(detector => {
      if (!controller.signal.aborted) setDetected({ audio, detector });
    }).catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [audio]);
  const trace = useMemo(() => detected?.audio === audio ? gateTrace(detected.detector, gate) : null, [audio, detected, gate]);
  useEffect(() => {
    useOverlay.setState({ audio, trace });
    return () => useOverlay.setState({ audio: null, trace: null });
  }, [audio, trace]);
  return <>
    <Slider name="Threshold" unit="dBFS" min={-96} max={0} step={.1} neutral={defaultGate.threshold} value={gate.threshold} change={threshold => update({threshold})}/>
    <div className="fx-segment" {...parameterReset(() => update({mute:false,trim:false}))}>
      <button aria-pressed={!gate.mute && !gate.trim} onClick={() => update({mute:false,trim:false})}>Reduce</button>
      <button aria-pressed={gate.mute} onClick={() => update({mute:true,trim:false})}>Mute (−∞)</button>
      <button aria-pressed={!!gate.trim} onClick={() => update({mute:false,trim:true})}>Trim</button>
    </div>
    {gate.trim && <Slider name="Minimum gap" unit="ms" min={0} max={2000} step={5} value={gate.minGap}
      neutral={defaultGate.minGap} change={minGap=>update({minGap})}/>}
    {!gate.mute && !gate.trim && <Slider name="Reduction" unit="dB" min={1} max={90} neutral={defaultGate.depth} value={gate.depth} change={depth => update({depth})}/>}
    <Slider name="Fade in" unit="ms" min={0} max={500} neutral={defaultGate.attack} value={gate.attack} change={attack => update({attack})}/>
    <Slider name="Hold" unit="ms" min={0} max={1000} neutral={defaultGate.hold} value={gate.hold} change={hold => update({hold})}/>
    <Slider name="Fade out" unit="ms" min={0} max={3000} neutral={defaultGate.release} value={gate.release} change={release => update({release})}/>
    <label className="gate-check" {...parameterReset(() => setGatePreview(true))}><input type="checkbox" checked={show} onChange={e => setGatePreview(e.target.checked)}/>Show gate overlay</label>
    <div className="gate-stats">{trace ? <>
      <span>{trace.seconds.toFixed(2)} s {gate.trim?'trimmed':'affected'}</span><span>Now <PlayheadReduction {...trace}/></span>
    </> : error ? 'Could not load the gate overlay.' : 'Detecting quiet passages…'}</div>
    <button className="fx-view" onClick={() => { setGatePreview(true); close(); }}>View on timeline</button>
    <p>Both channels open together. Fade in starts before the sound. {gate.trim ? 'Trim removes fully closed gaps and shortens the recording.' : 'Mute keeps the timing intact.'}</p>
  </>;
}

export function GateLayer({ audio, size, view }: PlotProps) {
  const ref = useRef<HTMLCanvasElement>(null);
  const visible = useAppStore(s => s.gatePreview && s.processorPanel === 'gate');
  const trace = useOverlay(s => s.audio === audio.audioBuffer ? s.trace : null);
  const gate = useAppStore(s => s.trackTools.gate);
  useEffect(() => {
    if (!visible || !trace || !size.width || !size.height) return;
    const { step, gain, floor } = trace;
    const el = ref.current, dpr = Math.min(2,devicePixelRatio);
    const w = el.width = Math.round(size.width*dpr);
    const h = el.height = Math.round(size.height*dpr);
    const ctx = el.getContext('2d');
    const start = view.startX * audio.audioBuffer.length / step;
    const stride = (view.endX-view.startX)*audio.audioBuffer.length / (step*w);
    const pane = h/audio.channels;
    ctx.fillStyle = '#007d67';
    // Average attenuation across the visible column. At high magnification
    // use the same linear interpolation as the PCM renderer.
    const weight = gate.trim || gate.mute ? 1 : .22 + .72 * Math.min(1, gate.depth / 36);
    const reduction = new Float32Array(w);
    for (let x=0; x<w; x++) {
      const a = start + x*stride, i = Math.floor(a);
      let value = gain[i] ?? 1;
      if (stride < 1) {
        const delta = (gain[i+1] ?? value)-value;
        if (delta>0 ? gate.attack : gate.release) value += delta*(a-i);
      } else {
        const end = Math.min(gain.length, Math.floor(a+stride));
        for (let j=i+1; j<end; j++) value += gain[j];
        value /= Math.max(1,end-i);
      }
      const depth = Math.min(1, Math.max(0, (1-value)/(1-floor)));
      reduction[x] = depth * weight;
      if (depth < .001) continue;
      ctx.globalAlpha = .36*depth*weight;
      ctx.fillRect(x,0,1,h);
      ctx.globalAlpha = .94*depth;
      for (let c=0;c<audio.channels;c++) ctx.fillRect(x,c*pane,1,4*dpr);
    }
    ctx.globalAlpha = 1;
    for (let c=0;c<audio.channels;c++) {
      ctx.beginPath();
      const top = c*pane + 7*dpr;
      for (let x=0; x<w; x++) ctx.lineTo(x,top + Math.min(38*dpr,pane*.25)*reduction[x]);
      ctx.strokeStyle = '#ffffffdf';
      ctx.lineWidth = 3*dpr;
      ctx.stroke();
      ctx.strokeStyle = '#006d56';
      ctx.lineWidth = 1.5*dpr;
      ctx.stroke();
    }
  }, [trace, visible, size, view, audio, gate]);
  if (!visible || !trace) return null;
  return <>
    <canvas ref={ref} aria-hidden="true" className="plot-layer gate-envelope"/>
    <button className="gate-legend" aria-label="Hide gate overlay" onPointerDown={e => e.stopPropagation()}
      onClick={() => useAppStore.getState().setGatePreview(false)}>
      <i/>{gate.trim ? 'Trim' : gate.mute ? 'Gate mute' : 'Gate −'+gate.depth+' dB'} · Now <PlayheadReduction {...trace}/><EyeOff size={13}/>
    </button>
  </>;
}
