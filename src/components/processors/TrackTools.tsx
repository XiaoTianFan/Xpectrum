import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowUpRight, AudioLines, Gauge, Headphones } from 'lucide-react';
import { useAppStore } from '../../store';
import { coefficients } from '../../lib/processors/eq';
import type { Effect } from '../../lib/processors/model';
import { renderEffect } from '../../lib/processors/render';
import type { Target, TargetReport } from '../../lib/processors/target';
import { Amount, Slider } from './Controls';
import { GateControls } from './Gate';
import { EQCurve, Equalizer } from './Equalizer';
import './tools.css';

function TargetControls({ value }: { value: Target }) {
  const change = (patch: Partial<Target>) => useAppStore.getState().setEffect({ ...value, ...patch });
  return <>
    <Slider name="Integrated" unit="LUFS" min={-36} max={-5} step={.1} value={value.lufs} change={lufs => change({lufs})}/>
    <Slider name="True peak" unit="dBTP" min={-12} max={0} step={.1} value={value.ceiling} change={ceiling => change({ceiling})}/>
    <div className="fx-presets">{[-23,-16,-14,-12].map(n => <button key={n} aria-label={n+' LUFS'}
      aria-pressed={value.lufs === n} onClick={() => change({ lufs: n })}>{n}</button>)}</div>
    <p>Set a loudness target and peak ceiling. Xpectrum searches for the closest fit and measures the result. Playback gain is excluded.</p>
  </>;
}

function Report({ report, target }: { report: TargetReport; target: Target }) {
  const { before, after, reduction } = report;
  return <div className="fx-report" role="status">
    <table><thead><tr><th></th><th>Before</th><th>Result</th></tr></thead>
      <tbody>
        <tr><th>LUFS</th><td>{before.lufs.toFixed(2)}</td><td>{after.lufs.toFixed(2)}</td></tr>
        <tr><th>dBTP</th><td>{before.peak.toFixed(2)}</td><td>{after.peak.toFixed(2)}</td></tr>
      </tbody>
    </table>
    <p>{reduction > .01 ? 'Max limiting '+reduction.toFixed(1)+' dB' : 'Gain only'} · {report.change>0?'+':''}{report.change.toFixed(1)} dB gain</p>
    {Math.abs(after.lufs-target.lufs)>.1 && <p className="fx-caution">Target missed by {Math.abs(after.lufs-target.lufs).toFixed(1)} LU. The peak ceiling takes priority.</p>}
  </div>;
}

export function TrackTools({ close }: { close: () => void }) {
  const audio = useAppStore(s => s.audioHistory[s.currentHistoryIndex]?.audioBuffer);
  const { eq, gate, loudness } = useAppStore(s => s.trackTools);
  const page = useAppStore(s => s.processorPanel);
  const processing = useAppStore(s => s.isProcessing);
  const monitor = useAppStore(s => s.monitor);
  const { setProcessorPanel, setEffect, setMonitor } = useAppStore.getState();
  const [modal, setModal] = useState(false);
  const [error, setError] = useState('');
  const [progress, setProgress] = useState<number>(null);
  const task = useRef<AbortController>(null);
  useEffect(() => () => task.current?.abort(), []);
  useEffect(() => setError(''), [audio, page, eq, gate, loudness]);
  if (!audio) return null;

  const rate = audio.sampleRate;
  const effect: Effect = page === 'gate' ? gate : page === 'loudness' ? loudness : eq;
  const live = effect.kind === 'eq' && effect.phase === 'low';
  const prepared = monitor?.kind === 'rendered' && monitor.effect === effect ? monitor : null;
  const listening = monitor?.kind === 'live' || prepared?.listen === true;
  const hasEQ = !!coefficients(eq, rate).length;
  const disabled = processing || (effect.kind === 'eq' && !hasEQ);
  const working = progress !== null;
  const report = prepared?.report;
  const title = page === 'loudness' ? 'Loudness' : page === 'gate' ? 'Noise gate' : 'EQ';
  const action = page === 'gate' ? 'gate' : page === 'loudness' ? 'loudness' : 'EQ';
  const apply = async (commit: boolean) => {
    if (task.current) return;
    const controller = task.current = new AbortController();
    setProgress(0);
    setError('');
    try {
      await renderEffect(effect, commit, controller.signal, n => setProgress(Math.round(n*100)));
      if (commit) { setModal(false); setProcessorPanel(null); close(); }
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'Could not process this recording.');
    } finally { task.current = null; setProgress(null); }
  };
  function preview() {
    if (live) setMonitor(listening ? null : {kind:'live'});
    else if (prepared) setMonitor({ ...prepared, listen: !listening });
    else void apply(false);
  }
  const showToggle = live || !!prepared;
  const actions = <div className="fx-actions">
    {report && <Report report={report} target={loudness} />}
    {error && <p role="alert" className="fx-caution">{error}</p>}
    {prepared?.peak > 1 && <p className="fx-caution">Peaks exceed 0 dBFS. Lower the level to avoid clipping.</p>}
    {working ? <div className="fx-buttons">
      <span role="status">Processing · {progress}%</span>
      <button onClick={() => task.current?.abort()}>Cancel</button>
    </div> : <div className="fx-buttons">
      <button disabled={processing || (disabled && !listening)} aria-pressed={showToggle ? listening : undefined} onClick={preview}
        aria-label={showToggle ? 'Preview '+title : page === 'loudness' ? 'Calculate loudness' : 'Prepare preview'}>
        {showToggle && <Headphones size={15}/>}{showToggle ? 'Preview' : page === 'loudness' ? 'Calculate' : 'Prepare preview'}
      </button>
      {(page !== 'loudness' || prepared) && <button className="fx-apply" disabled={disabled}
        onClick={() => apply(true)}>Apply {action}</button>}
    </div>}
    {listening && <p className="fx-listening">Preview on · Apply before exporting.</p>}
    {!listening && prepared && <p>Toggle Preview during playback to compare.</p>}
  </div>;
  if (page) return <section className="fx-tools">
    <header>
      <button className="fx-icon" aria-label="Back to edit tools" disabled={processing} onClick={() => setProcessorPanel(null)}>
        <ArrowLeft size={18}/>
      </button>
      <h3>{title}</h3><span>Whole track</span>
    </header>
    <fieldset disabled={processing}>
      {page === 'gate' ? <GateControls audio={audio} gate={gate} close={close}/> : <TargetControls value={loudness}/>}
    </fieldset>
    {actions}
  </section>;
  return <section className="fx-tools">
    <div className="fx-label">Whole track</div>
    <div className="eq-strip">
      <button aria-label="Equalizer" aria-haspopup="dialog" disabled={processing} onClick={() => setModal(true)}>
        <span>Equalizer <ArrowUpRight size={14}/></span>
        <EQCurve rate={rate} eq={eq} />
      </button>
      <Amount value={eq.amount} change={amount => { if (!processing) setEffect({ ...eq, amount }); }} />
    </div>
    {!modal && (hasEQ || listening || error) && actions}
    <div className="fx-buttons">
      <button disabled={processing} onClick={() => setProcessorPanel('loudness')}><Gauge size={16}/>Loudness</button>
      <button disabled={processing} onClick={() => setProcessorPanel('gate')}><AudioLines size={16}/>Noise gate</button>
    </div>
    {modal && <Equalizer eq={eq} rate={rate} close={() => setModal(false)} busy={working} actions={actions}/>}
  </section>;
}
