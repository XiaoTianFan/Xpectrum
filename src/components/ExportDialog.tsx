import { useEffect, useRef, useState } from 'react';
import { Download, X } from 'lucide-react';
import type { AudioHistoryState, SelectionArea } from '../store';
import { exportRecording } from '../lib/exportAudio';
import { ExportName, ExportType, useDownload, useExportFile } from './ExportFile';
import type { VideoSource } from '../lib/importAudio';
import { ExportAudition } from './ExportAudition';
import { useOvers } from './processors/PreviewGraph';
import type { ExportOptions } from '../lib/export/pcm';
import { exportPlan } from '../lib/export/render';
import { useAppStore } from '../store';
import { monitorMode } from '../lib/dsp/audition';
import './exportDialog.css';

const descriptions = {
  all: 'Save the complete recording with your edits.',
  time: 'Keep every frequency in the selected time ranges and skip the gaps.',
  inverse: 'Remove the drawn regions and keep the sound outside them.',
  regions: 'Isolate the time and frequency shapes you drew and skip the gaps.',
};

export function ExportDialog({ audio, video, selections, close }: {
  audio: Pick<AudioHistoryState,'sampleRate'|'channels'|'audioBuffer'|'sourceDepth'|'sourceFileName'|'operation'|'timeMap'>;
  video?: VideoSource; selections: SelectionArea[]; close: () => void;
}) {
  const inverted = useAppStore(s => s.selectionInverted);
  const monitor = useAppStore(monitorMode);
  const looping = useAppStore(s => s.isLooping);
  const edges = useAppStore(s => s.previewGainEdges ? s.hardness : undefined);
  const dialog = useRef<HTMLDialogElement>(null);
  const task = useRef<AbortController>(null);
  const [name, setName] = useState((audio.sourceFileName || 'audio').replace(/\.[^.]+$/, '') + '-xpectrum');
  const [options, setOptions] = useState<ExportOptions>({
    format: 'wav', scope: monitor === 'invert' || (!monitor && inverted) ? 'inverse' :
      monitor === 'solo' ? 'regions' : 'all', gainEdges: edges, loopPass: looping, rate: audio.sampleRate, channel: 'source', bitrate: 256,
    depth: audio.sourceDepth >= 32 ? 32 : audio.sourceDepth > 16 ? 24 : 16,
  });
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState('');
  const {download,deliver,clear} = useDownload();
  const busy = progress !== null;
  const [includeVideo, setIncludeVideo] = useState(false);
  const movie = !!video && includeVideo;
  const { scope } = options;
  const update = (change: Partial<ExportOptions>) => {
    setOptions({ ...options, ...change });
    clear();
    setError('');
  };
  const masked = scope === 'regions' || scope === 'inverse';
  const timeOnly = selections.every(s => s.type === 'time');
  const duration = exportPlan(audio.audioBuffer, selections, options).ranges
    .reduce((n, r) => n + r.end - r.start, 0) / audio.sampleRate;
  const {movieFormat,rate,format,compressed,depth,channels,bitrate,eligible,render,controls,ditherControls,resetDither}
    =useExportFile(audio,options,update,movie);
  const overs=useOvers(audio);
  const preview=useAppStore(s=>s.monitor?.kind==='live'||(s.monitor?.kind==='rendered'&&s.monitor.listen));
  const size = duration * (compressed ? bitrate * 1000 : rate * channels * depth) / 8;
  useEffect(() => {
    const el = dialog.current;
    el.showModal();
    return () => { task.current?.abort(); el.close(); };
  }, []);
  const run = async () => {
    if (task.current || !name.trim()) return;
    const controller = task.current = new AbortController();
    setError('');
    setProgress(0);
    try {
      const stats={saturated:0};
      const blob = movie
        ? await (await import('../lib/export/movie')).exportMovie(video, audio.audioBuffer, selections,
          render, movieFormat, controller.signal, setProgress, audio.timeMap, stats)
        : await exportRecording(audio.audioBuffer, selections, render, controller.signal, setProgress,stats);
      if (controller.signal.aborted) return;
      deliver(dialog.current,blob,name,format,stats.saturated);
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'Export failed. Try a shorter selection.');
    } finally {
      task.current = null;
      setProgress(null);
    }
  };
  return (
    <dialog ref={dialog} className="export-dialog" aria-labelledby="export-heading"
      onCancel={e => { e.preventDefault(); close(); }} onClick={e => { if (e.target === dialog.current && !busy) close(); }}>
      <form onSubmit={event => { event.preventDefault(); if (download) close(); else void run(); }}>
        <header>
          <h2 id="export-heading">Export</h2>
          <button type="button" aria-label="Close export" onClick={close}><X size={19} /></button>
        </header>
        <div className="export-scroll">
          <fieldset disabled={busy}>
            {video && <ExportType movie={movie} select={value=>{resetDither();setIncludeVideo(value);update({});}}/>}
            <ExportName name={name} format={format} rename={value=>{clear(); setName(value);}}/>
            {controls}
            {preview && <p role="status">Export uses applied edits. Apply your tool preview first to include it.</p>}
            {!!overs && <p role="alert">Track exceeds 0 dBFS. Lower gain or use 32-bit float to preserve peaks.</p>}
            {ditherControls}
            <label>Export range
              <select value={scope} onChange={e => update({ scope: e.target.value as ExportOptions['scope'] })}>
                <option value="all">Entire recording</option>
                <option value="time" disabled={!selections.length}>Selected time ranges</option>
                <option value="regions" disabled={!selections.length}>{inverted ? 'Drawn regions only' : 'Selected regions only'}</option>
                <option value="inverse" disabled={!selections.length}>Inverted selection</option>
              </select>
            </label>
            {scope === 'inverse' && (!timeOnly || options.gainEdges !== undefined) && (
              <label className="export-check"><input type="checkbox" checked={!!options.loopPass}
                onChange={e => update({ loopPass: e.target.checked })} />One loop pass</label>
            )}
            {masked && edges !== undefined && <label className="export-check">
              <input type="checkbox" checked={options.gainEdges !== undefined}
                onChange={e => update({ gainEdges: e.target.checked ? edges : undefined })} />
              Use preview gain edges ({edges}% hardness)
            </label>}
            {eligible && !busy && <ExportAudition audio={audio.audioBuffer} selections={selections} options={render}/>}
            <p>{scope === 'inverse' && timeOnly && options.gainEdges === undefined
              ? 'Join the unselected times in order. A fully selected recording gives silence.'
              : scope === 'inverse' && options.loopPass ? 'Hear everything outside the drawn mask for one pass through the loop.'
              : selections.length || movie ? descriptions[scope] : 'Draw a selection first to export a time range or isolated region.'}
              {movie && (scope === 'all' ? ' Your edited audio replaces the original soundtrack.' :
                ' The video follows the same cuts and uses your edited audio.')}</p>
          </fieldset>
          {error && <p role="alert">{error}</p>}
        </div>
        {!!download?.saturated && <div className="shrink-0 bg-amber-100 text-amber-950 text-xs px-4 py-2" role="status">
          {download.saturated.toLocaleString()} samples clipped in this export. Lower gain or use 32-bit float to preserve peaks.
        </div>}
        <footer>
          {busy ? <progress max={100} value={progress} aria-label={movie ? 'Exporting video' : 'Exporting audio'} /> : download ?
            <a href={download.url} download={download.filename}>Download again</a> :
            <span>{duration.toFixed(2)} s · {channels === 2 ? 'Stereo' : 'Mono'} · {movie ? format.toUpperCase() : '≈ ' + (size < 1e6 ? Math.ceil(size / 1000) + ' KB' : (size / 1e6).toFixed(1) + ' MB')}</span>}
          {busy ? <button key="cancel" type="button" onClick={event => {
            // An abort can restore the submit button before WebKit finishes
            // dispatching this click. Never let the tap start another export.
            event.preventDefault();
            task.current?.abort();
          }}>Cancel {progress}%</button> :
            <button type="submit" aria-label={download ? 'Done' : 'Export ' + format.toUpperCase()} disabled={!name.trim()}>{download ? 'Done' : <><Download size={16}/>Export</>}</button>}
        </footer>
      </form>
    </dialog>
  );
}
