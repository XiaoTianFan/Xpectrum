import { useState } from 'react';
import { ChartNoAxesCombined, ChevronDown, ChevronLeft, ChevronRight, Download, Eye, EyeOff, SlidersHorizontal } from 'lucide-react';
import { useAppStore, type AudioHistoryState } from '../../store';
import { allGroups, features, frameAt, groups, ids, overlay, reading, type Options, type Result } from '../../lib/analysis/model';
import { useAnalysis, type Session } from '../../lib/analysis/session';
import { download } from '../../lib/analysis/download';
import { seekPlaybackToProgress } from '../../lib/useAudioPlayback';
import './analysis.css';

export function AnalysisPanel({ audio, onClose }: { audio?: AudioHistoryState; onClose: () => void }) {
  const session = useAnalysis(audio?.audioBuffer, s => s);
  const { options, result, error, progress, start, cancel, change } = session;
  const [open, setOpen] = useState(false);
  if (!audio) return <div className="mir-panel">
    <h3>Music analysis</h3>
    <p>Open a recording to trace pitch, rhythm, dynamics, spectrum and timbre on the timeline.</p>
  </div>;
  const working = progress !== null;
  const expanded = !result || open;
  const changed = result && JSON.stringify(result.options) !== JSON.stringify(options);
  return <section className="mir-panel" aria-label="Music analysis">
    <div className="mir-head">
      <h3>Music analysis</h3>
      {result && <button aria-expanded={expanded} onClick={() => setOpen(!open)}>
        <SlidersHorizontal size={14}/>Setup
      </button>}
    </div>
    <div className="mir-file" title={audio.sourceFileName}>{audio.sourceFileName}</div>
    {expanded && <>
      <fieldset disabled={working}>
        <legend>Feature groups</legend>
        <div className="mir-groups">
          {allGroups.map(group => <label key={group}>
            <input type="checkbox" checked={options.groups.includes(group)}
              onChange={() => change({ groups: allGroups.filter(g => options.groups.includes(g) !== (g === group)) })} />
            {groups[group]}
          </label>)}
        </div>
        <div className="mir-setup">
          <label>Input
            <select value={options.input} onChange={e => change({ input: e.target.value as Options['input'] })}>
              <option value="source">{audio.channels === 1 ? 'Mono' : 'Stereo'}</option>
              {audio.channels === 2 && <>
                <option value="left">Left</option><option value="right">Right</option>
                <option value="mid">Mid</option><option value="side">Side</option>
              </>}
            </select>
          </label>
          <label>Time step
            <select value={options.stepMs} onChange={e => change({ stepMs: +e.target.value })}>
              {[10,20,40].map(v => <option key={v} value={v}>{v} ms</option>)}
            </select>
          </label>
          <label>Gate (dBFS)
            <select value={options.gate} onChange={e => change({ gate: +e.target.value })}>
              {[-75,-65,-55,-45,-35,-25].map(v => <option key={v} value={v}>{v}</option>)}
            </select>
          </label>
          <label>Onset sensitivity
            <select value={options.sensitivity} onChange={e => change({ sensitivity: +e.target.value })}>
              <option value={.55}>Low</option><option value={1}>Normal</option><option value={1.8}>High</option>
            </select>
          </label>
        </div>
      </fieldset>
      <p>Analyze the full edited track. Results stay on this device for this session.</p>
      {!working && <button className="mir-run" disabled={!options.groups.length}
        onClick={async () => {
          await start();
          setOpen(false);
          const current = useAppStore.getState();
          if (current.activeTab === 'analysis' && current.audioHistory[current.currentHistoryIndex] === audio)
            document.getElementById('tools-panel')?.scrollTo(0,0);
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
      <div className="mir-downloads">
        <button onClick={() => download(result, audio.sourceFileName, 'csv')}><Download size={14}/>Frames CSV</button>
        <button onClick={() => download(result, audio.sourceFileName, 'json')}><Download size={14}/>Summary JSON</button>
      </div>
      <div className="mir-meta">{result.options.input === 'source' ? (audio.channels === 1 ? 'Mono' : 'Stereo') : result.options.input}
        {' · '}{result.frames.toLocaleString()} frames · {Number((1000*result.hop/result.rate).toFixed(1))} ms step</div>
      <details className="mir-summary">
        <summary>Track summary<ChevronDown size={14}/></summary>
        <dl>{Object.entries(result.summary).map(([label, value]) =>
          <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
      </details>
      <div className="mir-highlights">
        {['Key estimate','Tempo (BPM)','A4 tuning (Hz)'].map((label,i) => result.summary[label] !== undefined &&
          <div key={label}><span>{['Key','BPM','A4 (Hz)'][i]}</span><strong>{result.summary[label]}</strong></div>)}
      </div>
      <Traces result={result} session={session}/>
      <button className="mir-show" onClick={onClose}>View timeline</button>
    </>}
  </section>;
}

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
      {ids.map(id => {
        if (!result.series[id] || !overlay(id)) return null;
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
    <p>Select a reading to plot it below the editor.</p>
    <div className="mir-list">
      {ids.map(id => result.series[id] && !overlay(id) && <button key={id}
        aria-label={features[id][0]} aria-pressed={lane === id} onClick={() => toggle(id)}>
        {lane === id ? <Eye size={15} /> : <EyeOff size={15}/>}
        <span>{features[id][0]}</span><output>{reading(result,id,frame)}</output>
      </button>)}
    </div>
  </>;
}
