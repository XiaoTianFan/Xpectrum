import { useEffect, useRef, useState } from 'react';
import { Download, X } from 'lucide-react';
import type { AudioHistoryState } from '../../store';
import { ids, features, allGroups, groups, type Feature, type Result } from '../../lib/analysis/model';
import { useAnalysis } from '../../lib/analysis/session';
import { prepare, filename, type DownloadOptions } from '../../lib/analysis/prepare';
import '../exportDialog.css';

export function DownloadResult({ audio, disabled }: { audio?: AudioHistoryState; disabled: boolean }) {
  const [opened, setOpened] = useState<Result>(null);
  const { result, progress, visible, lane } = useAnalysis(audio?.audioBuffer, s => s);
  return <>
    <button className="shrink-0 bg-brand-blue text-white py-3 font-bold tracking-widest text-xs uppercase hover:bg-brand-blue-hover disabled:opacity-50 rounded-sm"
      aria-haspopup="dialog" disabled={disabled || !result || progress !== null} onClick={() => setOpened(result)}>
      Download result
    </button>
    {opened === result && result && <ResultDialog result={result} visible={lane ? [...visible,lane] : visible}
      name={audio.sourceFileName} close={() => setOpened(null)} />}
  </>;
}

const datasets = { timeline: 'Time series', summary: 'Track summary', onsets: 'Onset times' } as const;
function toggle<T>(items: T[], item: T) {
  return items.includes(item) ? items.filter(v => v !== item) : [...items, item];
}

function ResultDialog({ result, visible, name, close }: {
  result: Result; visible: Feature[]; name: string; close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const task = useRef<AbortController>(null);
  const available = ids.filter(id => result.series[id]);
  const keys = Object.keys(result.summary);
  const [options, set] = useState<DownloadOptions>(() => ({
    name: (name || 'analysis').replace(/\.[^.]+$/, ''), dataset: 'timeline', formats: ['csv'],
    timeline: available, summary: keys, settings: true, unit: 'seconds',
  }));
  const [busy, setBusy] = useState(false);
  const [url, setUrl] = useState('');
  const [error, setError] = useState('');
  const { dataset, formats, timeline, summary } = options;
  const count = dataset === 'onsets' ? result.attacks.length : options[dataset].length;
  const ext = formats.length > 1 ? 'zip' : formats[0];
  const update = (patch: Partial<DownloadOptions>) => {
    set({ ...options, ...patch });
    setUrl('');
    setError('');
  };
  useEffect(() => {
    const el = dialog.current;
    el.showModal();
    return () => { task.current?.abort(); el.close(); };
  }, []);
  useEffect(() => () => {
    if (url) setTimeout(() => URL.revokeObjectURL(url), 60000);
  }, [url]);

  async function save() {
    if (busy || !count || !ext) return;
    const controller = task.current = new AbortController();
    setBusy(true);
    setError('');
    try {
      const blob = await prepare(result, options, controller.signal);
      if (controller.signal.aborted) return;
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      setUrl(link.href);
      link.download = filename(options);
      dialog.current.append(link);
      link.click();
      link.remove();
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'Could not prepare download.');
    } finally {
      setBusy(false);
    }
  }

  return <dialog ref={dialog} className="export-dialog mir-download" aria-labelledby="mir-download-title"
    onCancel={e => { e.preventDefault(); close(); }} onClick={e => { if (e.target === e.currentTarget) close(); }}>
    <form onSubmit={e => { e.preventDefault(); void save(); }}>
      <header><h2 id="mir-download-title">Download result</h2>
        <button type="button" aria-label="Close download" onClick={close}><X size={19}/></button>
      </header>
      <div className="export-scroll">
        <fieldset disabled={busy}>
          <div className="export-type" role="group" aria-label="Data">
            {(Object.keys(datasets) as (keyof typeof datasets)[]).map(id =>
              <button type="button" key={id} aria-pressed={id === dataset} onClick={() => update({ dataset: id })}>
                {datasets[id]}
              </button>)}
          </div>
          <label>File name
            <span className="export-name">
              <input aria-label="File name" value={options.name} maxLength={100} onChange={e => update({ name: e.target.value })}/>
              <span>-{dataset}{ext && '.' + ext}</span>
            </span>
          </label>
          <div className="mir-file-pair">
            <div><h3>Formats</h3>
              <div className="mir-formats">
                {(['csv','tsv','json'] as const).map(id => <label key={id}>
                  <input type="checkbox" checked={formats.includes(id)} onChange={() => update({ formats: toggle(formats,id) })}/>
                  {id.toUpperCase()}
                </label>)}
              </div>
            </div>
            {dataset !== 'summary' && <label>Timestamps
              <select value={options.unit} onChange={e => update({ unit: e.target.value as DownloadOptions['unit'] })}>
                <option value="seconds">Seconds</option><option value="milliseconds">Milliseconds</option>
              </select>
            </label>}
          </div>
          {formats.includes('json') && <label className="mir-include"><input type="checkbox"
            checked={options.settings} onChange={() => update({settings: !options.settings})}/>Include analysis settings in JSON</label>}
          {dataset !== 'onsets' && <div>
            <div className="mir-choose">
              <h3>Measurements</h3>
              <button type="button" onClick={() => update(dataset === 'summary' ? { summary: keys } : { timeline: available })}>All</button>
              {dataset === 'timeline' && <button type="button" disabled={!visible.length} onClick={() => update({ timeline: visible })}>Visible</button>}
              <button type="button" onClick={() => update({ [dataset]: [] })}>None</button>
            </div>
            {dataset === 'summary' ? <div className="mir-checks">
              {keys.map(label => <label key={label}><input type="checkbox" checked={summary.includes(label)}
                onChange={() => update({summary: toggle(summary,label)})}/>{label}</label>)}
            </div> : allGroups.map(group => {
              const items = available.filter(id => features[id][1] === group);
              return items.length > 0 && <div key={group} className="mir-group">
                <h4>{groups[group]}</h4>
                <div className="mir-checks">
                  {items.map(id => <label key={id}><input type="checkbox" checked={timeline.includes(id)}
                    onChange={() => update({timeline: toggle(timeline,id)})}/>{features[id][0]}</label>)}
                </div>
              </div>;
            })}
          </div>}
        </fieldset>
      </div>
      <footer>
        {error ? <p role="alert">{error}</p> : url ? <a href={url} download={filename(options)}>Download again</a> :
          <span role="status">{!ext ? 'Choose a format' : dataset === 'onsets' ? count + ' onsets' : count + ' selected'}
            {ext === 'zip' && ' · ZIP'}</span>}
        <button type="submit" disabled={busy || !ext || !count}><Download size={16}/>{busy ? 'Preparing…' : 'Download'}</button>
      </footer>
    </form>
  </dialog>;
}
