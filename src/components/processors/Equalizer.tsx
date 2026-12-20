import { HistoryButtons } from '../EditorHistory';
import { LiveSpectrum, SpectrumKey } from './LiveSpectrum';
import { parameterReset } from '../parameterReset';
import { createPortal } from 'react-dom';
import { useEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { Pause, Play, Plus, RotateCcw, Trash2, X } from 'lucide-react';
import { useAppStore } from '../../store';
import { toggleAudioPlayback } from '../../lib/useAudioPlayback';
import { coefficients, defaultEQ, eqMaxHz, hasGain, magnitude, shapes, type Band, type EQ, type Shape } from '../../lib/processors/eq';
import { matchEQ, prepareEQ } from '../../lib/processors/matchEQ';
import { Amount, Choice, Slider } from './Controls';

export function EQCurve({ eq, rate, selected, edit }: {
  eq: EQ; rate: number; selected?: number; edit?: (index: number, patch: Partial<Band>) => void;
}) {
  const plot = useRef<SVGSVGElement>(null);
  const drag = useRef<number>(null);
  const hit = useRef<number>(null);
  const [width, setWidth] = useState(640);
  const small = !edit;
  useEffect(() => {
    if (small) return;
    const element = plot.current;
    const observer = new ResizeObserver(() => setWidth(Math.max(220, element.clientWidth)));
    observer.observe(element);
    return () => observer.disconnect();
  }, [small]);
  const w = small ? 210 : width, h = small ? 42 : width < 470 ? 184 : 244;
  const x0 = small ? 0 : 32, x1 = small ? w : w - 16;
  const y0 = small ? 1 : 13, y1 = small ? h-1 : h - 24;
  const max = eqMaxHz(rate);
  const x = (hz: number) => x0 + Math.log(hz/20) / Math.log(max/20) * (x1-x0);
  const y = (db: number) => y0 + (18 - Math.max(-18, Math.min(18, db))) / 36 * (y1-y0);
  const freq = (t: number) => 20 * (max/20)**t;
  const path = useMemo(() => {
    const filters = coefficients(eq, rate);
    const points = small ? 110 : Math.round(width);
    // A narrow notch can fall entirely between adjacent plot pixels.
    // Sample every active center as well as the regular log grid.
    const grid = Array.from({ length: points + 1 }, (_, i) => i / points);
    for (const band of eq.bands) {
      if (band.enabled && band.hz >= 20 && band.hz <= max) grid.push(Math.log(band.hz / 20) / Math.log(max / 20));
    }
    return grid.sort((a, b) => a - b).map((t, i) => {
      const db = 20 * Math.log10(magnitude(filters, freq(t), rate));
      return (i ? 'L' : 'M') + (x0 + t*(x1-x0)).toFixed(1) + ' ' + y(db).toFixed(2);
    }).join(' ');
  }, [eq, rate, width, small]);
  function position(e: PointerEvent<SVGSVGElement>) {
    const b = plot.current.getBoundingClientRect();
    return [(e.clientX-b.left)*w/b.width, (e.clientY-b.top)*h/b.height];
  }
  function move(e: PointerEvent<SVGSVGElement>) {
    if (drag.current === null || !plot.current.hasPointerCapture(e.pointerId)) return;
    const i = drag.current, [cx,cy] = position(e);
    const hz = Math.round(freq(Math.max(0, Math.min(1, (cx-x0)/(x1-x0)))));
    const gain = Math.round(Math.min(18, Math.max(-18, 18 - 36*(cy-y0)/(y1-y0))) * 10)/10;
    edit(i, { hz, ...(hasGain(eq.bands[i].type) ? { gain } : {}) });
  }
  const frequencies = width < 490 ? [30,100,500,2000,10000] : [30,60,125,250,500,1000,2000,4000,8000,16000];
  return <svg className={small ? 'eq-mini' : 'eq-plot'} ref={plot} viewBox={'0 0 '+w+' '+h}
    height={h} preserveAspectRatio="none" role="img" aria-label={small ? 'EQ curve preview' : 'EQ response with live playback spectrum before and after EQ. Drag band points to change frequency and gain.'}
    {...parameterReset(() => {
      if (selected === undefined || hit.current !== selected) return;
      const b = eq.bands[selected];
      edit(selected, hasGain(b.type) ? { gain: 0 } : { gain: 0, type: b.initial?.type ?? 'bell' });
    }, small)}
    onPointerDown={e => {
      if (small || !e.isPrimary) return;
      const [cx,cy] = position(e);
      let closest = 23, index = -1;
      eq.bands.forEach((b,i) => {
        const distance = Math.hypot(cx-x(b.hz),cy-y(hasGain(b.type) ? b.gain : 0));
        if (distance < closest) { index = i; closest = distance; }
      });
      hit.current = index;
      if (index < 0) return;
      drag.current = index;
      e.currentTarget.setPointerCapture(e.pointerId);
      edit(index, {});
    }}
    onPointerMove={move} onLostPointerCapture={() => { drag.current = null; }}>
    {(small ? [100,1000,10000] : frequencies).filter(hz => hz < max).map(hz =>
      <g key={hz}>
        <path d={'M'+x(hz)+' '+y0+'V'+y1} stroke="#dededb" />
        {!small && <text x={x(hz)} y={h-7} textAnchor="middle">{hz>=1000 ? hz/1000+'k' : hz}</text>}
      </g>)}
    {(small ? [0] : [-18,-12,-6,0,6,12,18]).map(db => <g key={db}>
      <path d={'M'+x0+' '+y(db)+'H'+x1} stroke={db === 0 ? '#a3a5b3' : '#e5e4e1'}/>
      {!small && <text x={x0-6} y={y(db)+4} textAnchor="end">{db>0 ? '+'+db : db}</text>}
    </g>)}
    {!small && <LiveSpectrum eq={eq} rate={rate} low={20} high={max} x0={x0} x1={x1} y0={y0} y1={y1} />}
    <path d={path+' L'+x1+' '+y(0)+' H'+x0+'Z'} fill="#002fa719" />
    <path d={path} stroke="#002fa7" strokeWidth={small ? 1.6 : 2.4} fill="none" vectorEffect="non-scaling-stroke"/>
    {!small && eq.bands.map((b,i) => <g key={i} transform={'translate('+x(b.hz)+','+y(hasGain(b.type) ? b.gain : 0)+')'}>
      <circle r={i === selected ? 11 : 9} stroke={b.enabled ? '#002fa7' : '#928e8a'} strokeWidth={1.7}
        fill={i === selected && b.enabled ? '#002fa7' : '#fff'}/>
      <text y={4} textAnchor="middle" style={{ fontWeight: 800, fill: i===selected && b.enabled ? '#fff' : b.enabled ? '#002fa7' : '#928e8a' }}>{i+1}</text>
    </g>)}
  </svg>;
}

export function Equalizer({ eq, rate, close, actions, busy }: {
  eq: EQ; rate: number; close: () => void; actions: ReactNode; busy: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [selectedIndex, setIndex] = useState(0);
  const index = Math.min(selectedIndex, eq.bands.length - 1);
  const playing = useAppStore(s => s.isPlaying);
  const others=useAppStore(s=>s.recordings).filter(r=>r.parked);
  const [reference,choose]=useState(others[0]?.id);
  const [warning,warn]=useState('');
  const [matching, setMatching] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const band = eq.bands[index];
  const neutral = band.initial ?? band;
  const { setEffect } = useAppStore.getState();
  const update = (patch: Partial<EQ>) => setEffect({ ...eq, ...patch });
  async function match() {
    const source = useAppStore.getState();
    const target = others.find(r => r.id === reference)?.parked;
    if (!target || request.current) return;
    const current = source.audioHistory[source.currentHistoryIndex];
    const other = target.audioHistory[target.currentHistoryIndex];
    const controller = new AbortController();
    request.current = controller;
    setMatching(true);
    warn('');
    try {
      await prepareEQ([current, other], controller.signal);
      const latest = useAppStore.getState();
      const ref = latest.recordings.find(r => r.id === reference)?.parked;
      if (controller.signal.aborted || latest.isProcessing || latest.trackTools.eq !== eq ||
          latest.audioHistory[latest.currentHistoryIndex] !== current ||
          ref?.audioHistory[ref.currentHistoryIndex] !== other) return;
      const bands = matchEQ(current, other);
      update({ bands, amount: 100 });
      setIndex(Math.max(0, bands.findIndex(b => b.gain !== 0)));
    } catch (e) {
      if (!controller.signal.aborted) warn(e.message);
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setMatching(false);
    }
  }
  const edit = (i: number, patch: Partial<Band>) => {
    setIndex(i);
    if (Object.keys(patch).length) update({ bands: eq.bands.map((b,j) => i===j ? { ...b, initial: b.initial ?? { hz: b.hz, q: b.q, type: b.type }, ...patch } : b) });
  };
  const add = () => {
    const max = eqMaxHz(rate);
    const hz = [20,...eq.bands.map(b => b.hz),max].sort((a,b) => a-b);
    let pick = 1;
    for (let i=2; i<hz.length; i++) if (hz[i]/hz[i-1] > hz[pick]/hz[pick-1]) pick = i;
    setIndex(eq.bands.length);
    update({ bands: [...eq.bands, { type: 'bell', gain: 0, q: 1, enabled: true, hz: Math.round(Math.sqrt(hz[pick]*hz[pick-1])) }] });
  };
  useEffect(() => { dialog.current.showModal(); }, []);
  // The responsive drawer can be hidden when a tablet rotates. Keep the
  // modal in the top layer, outside that drawer's display and scroll rules.
  return createPortal(<div className="fx-tools eq-host"><dialog className="eq-dialog" ref={dialog} aria-label="Equalizer" onCancel={e => { if (busy) e.preventDefault(); }}
    onClick={e => { if (!busy && e.target === dialog.current) close(); }} onClose={close}>
    <div>
      <header>
        <h2>Equalizer</h2>
        <HistoryButtons />
        <button disabled={busy} className="fx-icon" onClick={toggleAudioPlayback} aria-label={playing ? 'Pause EQ playback' : 'Play EQ playback'}>
          {playing ? <Pause size={17} fill="currentColor" /> : <Play size={17} fill="currentColor"/>}
        </button>
        <button disabled={busy} className="fx-icon" onClick={close} aria-label="Collapse equalizer"><X size={19}/></button>
      </header>
      <fieldset disabled={busy || matching}>
        <div className="fx-segment" aria-label="Phase response" {...parameterReset(() => update({phase: 'low'}))} role="group">
          <button aria-pressed={eq.phase === 'low'} onClick={() => update({ phase: 'low' })}>Low latency</button>
          <button aria-pressed={eq.phase === 'linear'} onClick={() => update({ phase: 'linear' })}>Linear phase</button>
        </div>
        {others.length>0 && <div className="flex gap-2 items-center text-xs">
          <label className="shrink-0" htmlFor="eq-reference">Reference</label>
          <select className="min-w-0 flex-1 rounded border border-stone-300 bg-white p-2" id="eq-reference" value={reference}
            onChange={e=>{choose(+e.target.value);warn('');}}>
            {others.map(r=><option key={r.id} value={r.id}>{r.label} · {r.name}</option>)}
          </select>
          <button className="shrink-0 rounded bg-[#002fa7] text-white px-3 py-2"
            title="Fit up to eight bands to the reference spectrum, compensating for overall level"
            onClick={match} aria-busy={matching}>{matching ? 'Matching…' : 'Match EQ'}</button>
        </div>}
        {warning && <p role="alert">{warning}</p>}
        <SpectrumKey eq />
        <EQCurve eq={eq} rate={rate} selected={index} edit={edit} />
        <div className="eq-bands">
          {eq.bands.map((b,i) => <button key={i} aria-label={'Band '+(i+1)} data-bypass={!b.enabled}
            aria-pressed={i===index} onClick={() => setIndex(i)}>{i+1}</button>)}
          <button aria-label="Add band" disabled={eq.bands.length>=8} onClick={add}><Plus size={16}/></button>
          <button aria-label="Remove band" disabled={eq.bands.length===1} onClick={() => {
            update({ bands: eq.bands.filter((_,i) => i!==index) });
            setIndex(Math.max(0,index-1));
          }}><Trash2 size={15}/></button>
        </div>
        <div className="eq-parameters" key={index}>
          <div className="eq-filter">
            <label {...parameterReset(() => edit(index,{enabled:true}))}><input type="checkbox" checked={band.enabled} onChange={e => edit(index,{enabled:e.target.checked})}/> Band {index+1}</label>
            <Choice name="Band shape" value={band.type} neutral={neutral.type}
              options={Object.entries(shapes) as [Shape, string][]} change={type => edit(index,{type})}/>
          </div>
          <Slider name="Frequency" neutral={neutral.hz} value={band.hz} unit="Hz" min={20} max={eqMaxHz(rate)} log change={hz => edit(index,{hz})}/>
          <Slider name="Gain" neutral={0} unit="dB" value={hasGain(band.type) ? band.gain : 0} min={-18} max={18} step={.1}
            disabled={!hasGain(band.type)} change={gain => edit(index,{gain})}/>
          <Slider name="Q" neutral={neutral.q} value={band.q} min={.2} max={16} step={.01} log change={q => edit(index,{q})}/>
        </div>
        <div className="eq-foot">
          <button onClick={() => { setEffect(defaultEQ(rate)); setIndex(0); }}><RotateCcw size={15}/>Reset</button>
          <span>Amount</span><Amount value={eq.amount} change={amount => update({amount})}/>
        </div>
      </fieldset>
      {actions}
    </div>
  </dialog></div>, document.body);
}
