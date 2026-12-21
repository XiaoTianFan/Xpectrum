import { parameterReset } from '../parameterReset';
import { useState } from 'react';
import { ChartNoAxesCombined, ChevronDown, ChevronLeft, ChevronRight, Eye, EyeOff, SlidersHorizontal } from 'lucide-react';
import { useAppStore, type AudioHistoryState } from '../../store';
import { defaults, features, frameAt, ids, loudnessWindows, overlay, reading, tempoRanges, type Options, type Result } from '../../lib/analysis/model';
import { useAnalysis, type Session } from '../../lib/analysis/session';
import { seekPlaybackToProgress } from '../../lib/useAudioPlayback';
import './analysis.css';

export function AnalysisPanel({ audio }: { audio?: AudioHistoryState }) {
  const session = useAnalysis(audio?.audioBuffer, s => s);
  const { options, result, error, progress, start, cancel, change } = session;
  const [open, setOpen] = useState(false);
  if (!audio) return <div className="panel-scroll mir-panel">
    <p>Open a recording to trace pitch, rhythm, dynamics, spectrum and timbre on the timeline.</p>
  </div>;
  const working = progress !== null;
  const expanded = !result || open;
  const changed = result && JSON.stringify(result.options) !== JSON.stringify(options);
  return <section className="panel-scroll mir-panel" aria-label="Music analysis">
    {result && <div className="mir-overview">
      <button className="mir-settings" aria-expanded={expanded} onClick={() => setOpen(!open)}>
        <SlidersHorizontal size={14}/>Setup
      </button>
      <details className="mir-summary">
        <summary>Track summary<ChevronDown size={14}/></summary>
        <dl>{Object.entries(result.summary).map(([label, value]) =>
          <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
      </details>
    </div>}
    {expanded && <>
      <fieldset disabled={working}>
        <div className="mir-setup">
          <label {...parameterReset(() => change({ input: defaults.input }))}>Input
            <select value={options.input} onChange={e => change({ input: e.target.value as Options['input'] })}>
              <option value="source">{audio.channels === 1 ? 'Mono' : 'Stereo'}</option>
              {audio.channels === 2 && <>
                <option value="left">Left</option><option value="right">Right</option>
                <option value="mid">Mid</option><option value="side">Side</option>
              </>}
            </select>
          </label>
          <label {...parameterReset(() => change({ stepMs: defaults.stepMs }))}>Time step
            <select value={options.stepMs} onChange={e => change({ stepMs: +e.target.value })}>
              {[10,20,40].map(v => <option key={v} value={v}>{v} ms</option>)}
            </select>
          </label>
          <label {...parameterReset(() => change({ gate: defaults.gate }))}>Gate (dBFS)
            <select value={options.gate} onChange={e => change({ gate: +e.target.value })}>
              {[-75,-65,-55,-45,-35,-25].map(v => <option key={v} value={v}>{v}</option>)}
            </select>
          </label>
          <label {...parameterReset(() => change({ sensitivity: defaults.sensitivity }))}>Onset sensitivity
            <select value={options.sensitivity} onChange={e => change({ sensitivity: +e.target.value })}>
              <option value={.55}>Low</option><option value={1}>Normal</option><option value={1.8}>High</option>
            </select>
          </label>
          <label {...parameterReset(() => change({ tempoRange: defaults.tempoRange }))}>Tempo range
            <select value={options.tempoRange} onChange={e => change({ tempoRange: e.target.value as Options['tempoRange'] })}>
              {Object.entries(tempoRanges).map(([key, [lo,hi]]) => <option key={key} value={key}>{lo}–{hi} BPM</option>)}
            </select>
          </label>
          <label {...parameterReset(() => change({ tempoWindow: defaults.tempoWindow }))}>Tempo window
            <select value={options.tempoWindow} onChange={e => change({tempoWindow: +e.target.value})}>
              {[4,8,12,16].map(seconds => <option key={seconds} value={seconds}>{seconds} s</option>)}
            </select>
          </label>
        </div>
      </fieldset>
      {!working && <button className="mir-run"
        onClick={async event => {
          const panel = event.currentTarget.closest('.mir-panel');
          await start();
          setOpen(false);
          const current = useAppStore.getState();
          if (current.activeTab === 'analysis' && current.audioHistory[current.currentHistoryIndex] === audio) {
            panel?.scrollTo(0, 0);
            document.getElementById('tools-panel')?.scrollTo(0, 0);
          }
        }}>
        <ChartNoAxesCombined size={16}/>{result ? 'Update analysis' : 'Run analysis'}
      </button>}
    </>}
    {working && <div className="mir-busy" role="status">
      <progress max={1} value={progress}/>{Math.round(progress*100)}%
      <button onClick={cancel}>Cancel</button>
    </div>}
    {error && <p role="alert">{error}</p>}
    {result && <>
      {changed && <p>Showing the previous run until you update.</p>}
      <div className="mir-highlights">
        {['Key estimate','Tempo (BPM)','A4 tuning (Hz)','Integrated LUFS'].map((label,i) => result.summary[label] !== undefined &&
          <div key={label} title={label}><span>{['Key','BPM','A4 (Hz)','LUFS-I'][i]}</span><strong>{result.summary[label]}</strong></div>)}
      </div>
      <Traces result={result} session={session}/>
    </>}
  </section>;
}

// Keep local tempo next to pitch without reordering the CSV columns.
const traces = ids.filter(overlay).sort((a, b) => {
  const rank = (id: string) => id === 'pitch' ? 0 : id === 'tempo' ? 1 : 2;
  return rank(a) - rank(b);
});

function Traces({ result, session }: { result: Result; session: Session }) {
  const frame = useAppStore(s => frameAt(result, s.playheadProgress * result.duration / 100));
  const { lane, visible, toggle, hide } = session;
  function jump(next: boolean) {
    const time = useAppStore.getState().playheadProgress * result.duration / 100;
    const times = result.attacks;
    const to = next ? times.find(t => t > time + .025) ?? times[0] :
      times.slice().reverse().find(t => t < time - .025) ?? times.at(-1);
    void seekPlaybackToProgress(to * 100 / result.duration);
  }
  return <>
    <div className="mir-head">
      <h4>At playhead · {(frame * result.hop / result.rate).toFixed(2)} s</h4>
      <button onClick={hide} disabled={!lane && !visible.length}>Hide all</button>
    </div>
    <div className="mir-list">
      {traces.map(id => {
        if (!result.series[id]) return null;
        const active = visible.includes(id);
        return <button key={id} aria-label={features[id][0]} aria-pressed={active} onClick={() => toggle(id)}>
          {active ? <Eye size={15} color={overlay(id)} /> : <EyeOff size={15}/>}
          <span>{features[id][0]}</span><output>{reading(result, id, frame)}</output>
        </button>;
      })}
      {result.attacks.length > 0 && <div className="mir-jump">
        <button aria-label="Previous onset" onClick={() => jump(false)}><ChevronLeft size={16}/></button>
        Jump to onset
        <button aria-label="Next onset" onClick={() => jump(true)}><ChevronRight size={16}/></button>
      </div>}
    </div>
    <h4>Detail lane</h4>
    <div className="mir-list">
      {ids.map(id => result.series[id] && !overlay(id) && <button key={id} title={loudnessWindows[id]}
        aria-label={features[id][0]} aria-pressed={lane === id} onClick={() => toggle(id)}>
        {lane === id ? <Eye size={15} /> : <EyeOff size={15}/>}
        <span>{features[id][0]}</span><output>{reading(result,id,frame)}</output>
      </button>)}
    </div>
  </>;
}
