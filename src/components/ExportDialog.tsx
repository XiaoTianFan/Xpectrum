import { useMemo, useEffect, useRef, useState } from 'react';
import { Download, X } from 'lucide-react';
import type { AudioHistoryState, SelectionArea } from '../store';
import { exportName, exportRecording } from '../lib/exportAudio';
import type { MovieFormat } from '../lib/export/movie';
import type { VideoSource } from '../lib/importAudio';
import { ExportAudition } from './ExportAudition';
import { useOvers } from './processors/PreviewGraph';
import { exactPCM, type Dither, type ExportOptions } from '../lib/export/pcm';
import { exportPlan } from '../lib/export/render';
import { useAppStore } from '../store';
import { monitorMode } from '../lib/dsp/audition';
import './exportDialog.css';

const mp3Rates = [32000, 44100, 48000];
const descriptions = {
  all: 'Save the complete recording with your edits.',
  time: 'Keep every frequency in the selected time ranges and skip the gaps.',
  inverse: 'Remove the drawn regions and keep the sound outside them.',
  regions: 'Isolate the time and frequency shapes you drew and skip the gaps.',
};

export function ExportDialog({ audio, video, selections, close, mix=false }: {
  audio: Pick<AudioHistoryState,'sampleRate'|'channels'|'audioBuffer'|'sourceDepth'|'sourceFileName'|'operation'|'timeMap'> & {position?:number};
  mix?: boolean; video?: VideoSource; selections: SelectionArea[]; close: () => void;
}) {
  const inverted = useAppStore(s => s.selectionInverted);
  const monitor = useAppStore(monitorMode);
  const looping = useAppStore(s => s.isLooping);
  const edges = useAppStore(s => s.previewGainEdges ? s.hardness : undefined);
  const dialog = useRef<HTMLDialogElement>(null);
  const task = useRef<AbortController>(null);
  const [name, setName] = useState((audio.sourceFileName || 'audio').replace(/\.[^.]+$/, '') + '-xpectrum');
  const [options, setOptions] = useState<ExportOptions>({
    format: 'wav', scope: mix ? 'all' : monitor === 'invert' || (!monitor && inverted) ? 'inverse' :
      monitor === 'solo' ? 'regions' : 'all', gainEdges: mix ? undefined : edges, loopPass: mix ? false : looping, rate: audio.sampleRate, channel: 'source', bitrate: 256,
    depth: audio.sourceDepth >= 32 ? 32 : audio.sourceDepth > 16 ? 24 : 16,
  });
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [download, setDownload] = useState<{ url: string; filename: string; saturated:number }>(null);
  const busy = progress !== null;
  const [includeVideo, setIncludeVideo] = useState(false);
  const [movieFormat, setMovieFormat] = useState<MovieFormat>('mp4');
  const [movieRate, setMovieRate] = useState(audio.sampleRate);
  const movie = !!video && includeVideo;
  const { scope, channel, depth } = options;
  const format = movie ? movieFormat : options.format;
  const compressed = format === 'mp3' || format === 'mp4' || format === 'webm';
  const pcmRate = useRef(audio.sampleRate);
  const rates = format === 'webm' ? [48000] : format === 'mp4' ? [44100, 48000] : format === 'mp3' ? mp3Rates :
    [...new Set([audio.sampleRate, 8000, 16000, 22050, 32000, 44100, 48000, 88200, 96000])].sort((a, b) => a - b);
  const rate = movie ? (rates.includes(movieRate) ? movieRate : 48000) : options.rate;
  const update = (change: Partial<ExportOptions>) => {
    setOptions({ ...options, ...change });
    setDownload(null);
    setError('');
  };
  const masked = scope === 'regions' || scope === 'inverse';
  const timeOnly = selections.every(s => s.type === 'time');
  const duration = exportPlan(audio.audioBuffer, selections, options).ranges
    .reduce((n, r) => n + r.end - r.start, 0) / audio.sampleRate;
  const channels = channel === 'source' ? audio.channels : 1;
  // AAC-LC is limited to 6144 bits per 1024 samples for a mono stream.
  const bitrates = format === 'mp4' && channels === 1 ? [128, 160, 192, 256] : [128, 160, 192, 256, 320];
  const bitrate = Math.min(options.bitrate, bitrates.at(-1));
  const [seed]=useState(()=>crypto.getRandomValues(new Uint32Array(1))[0]);
  const [mode,setMode]=useState<Dither|'auto'>('auto');
  const eligible=!compressed && depth!==32;
  const exact=eligible && exactPCM(audio,{...options,rate});
  const dither=!eligible?'off':mode==='auto'?(exact?'off':'triangular'):mode;
  const render=useMemo<ExportOptions>(()=>({...options,rate,bitrate,seed,dither,format:movie?'wav':options.format}),
    [options,rate,bitrate,seed,dither,movie]);
  const overs=useOvers(audio);
  const preview=useAppStore(s=>s.monitor?.kind==='live'||(s.monitor?.kind==='rendered'&&s.monitor.listen));
  const size = duration * (compressed ? bitrate * 1000 : rate * channels * depth) / 8;
  useEffect(() => {
    const el = dialog.current;
    el.showModal();
    return () => { task.current?.abort(); el.close(); };
  }, []);
  useEffect(() => () => {
    if (download) window.setTimeout(() => URL.revokeObjectURL(download.url), 60000);
  }, [download]);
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
      const url = URL.createObjectURL(blob);
      const filename = exportName(name, format);
      setDownload({ url, filename, saturated:stats.saturated });
      // Retain a user-activated download link for mobile browsers that
      // block automatic downloads after asynchronous processing.
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      dialog.current.append(link);
      link.click();
      link.remove();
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
          <h2 id="export-heading">{mix ? 'Export mixdown' : 'Export'}</h2>
          <button type="button" aria-label="Close export" onClick={close}><X size={19} /></button>
        </header>
        <div className="export-scroll">
          <fieldset disabled={busy}>
            {video && <div className="export-type" role="group" aria-label="Export type">
              <button type="button" aria-pressed={!movie} onClick={() => { setMode("auto"); setIncludeVideo(false); update({}); }}>
                Audio only
              </button>
              <button type="button" aria-pressed={movie} onClick={() => { setMode("auto"); setIncludeVideo(true); update({}); }}>
                Video + audio
              </button>
            </div>}
            <label>File name
              <span className="export-name"><input required aria-label="File name" maxLength={100} value={name} spellCheck={false}
                onChange={e => { setDownload(null); setName(e.target.value); }} /><span aria-hidden="true">.{format}</span></span>
            </label>
            <div className="export-pair">
              <label>Format
                <select value={format} onChange={e => {
                  setMode("auto");
                  if (movie) {
                    setMovieFormat(e.target.value as MovieFormat);
                    update({});
                  } else {
                    const next = e.target.value as ExportOptions['format'];
                    if (format !== 'mp3') pcmRate.current = rate;
                    update({ format: next, rate: next === 'mp3' ? (mp3Rates.includes(rate) ? rate : 48000) : pcmRate.current });
                  }
                }}>
                  {movie ? <>
                    <option value="mp4">MP4 · AAC</option><option value="mov">MOV · PCM</option><option value="webm">WebM · Opus</option>
                  </> : <>
                    <option value="wav">WAV</option><option value="aiff">AIFF</option><option value="mp3">MP3</option>
                  </>}
                </select>
              </label>
              {compressed ? <label>Bit rate
                <select value={bitrate} onChange={e => update({ bitrate: +e.target.value })}>
                  {bitrates.map(v => <option key={v} value={v}>{v} kbps</option>)}
                </select>
              </label> : <label>Bit depth
                <select value={depth} onChange={e => update({ depth: +e.target.value as ExportOptions['depth'] })}>
                  <option value={16}>16-bit</option><option value={24}>24-bit</option>
                  <option value={32}>{format === 'aiff' ? '32-bit PCM' : '32-bit float'}</option>
                </select>
              </label>}
              <label>Sample rate
                <select value={rate} disabled={rates.length === 1} onChange={e => {
                  setMode("auto");
                  if (movie) { setMovieRate(+e.target.value); update({}); }
                  else update({ rate: +e.target.value });
                }}>
                  {rates.map(r => <option key={r} value={r}>{r / 1000} kHz</option>)}
                </select>
              </label>
              <label>Channels
                <select value={channel} onChange={e => update({ channel: e.target.value as ExportOptions['channel'] })}>
                  <option value="source">{audio.channels === 1 ? 'Mono' : 'Stereo'}</option>
                  {audio.channels === 2 && <>
                    <option value="left">Left</option><option value="right">Right</option>
                    <option value="mid">Mid (L + R) / 2</option><option value="side">Side (L − R) / 2</option>
                  </>}
                </select>
              </label>
            </div>
            {!mix && preview && <p role="status">Export uses applied edits. Apply your tool preview first to include it.</p>}
            {!!overs && <p role="alert">Track exceeds 0 dBFS. Lower gain or use 32-bit float to preserve peaks.</p>}
            {eligible && <>
              <label>Dither
                <select value={mode} onChange={e=>{setMode(e.target.value as typeof mode);update({});}}>
                  <option value="auto">Auto · {exact?'Off':'Triangular'}</option>
                  <option value="off">Off</option>
                  <option value="triangular">Triangular</option>
                  <option value="highpass">High-pass triangular</option>
                </select>
              </label>
              <p>{mode==='highpass'?'Moves noise toward high frequencies. Use care at low sample rates.':
                exact ? dither==='off'?'Source samples already fit this bit depth.':'Source samples already fit. This adds noise even in silence.':
                dither==='off'?'Round to the nearest integer without adding noise.':
                'Triangular dither reduces rounding distortion in quiet passages at '+depth+' bits.'}</p>
            </>}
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
            {eligible && !busy && <ExportAudition audio={audio.audioBuffer} selections={selections} options={render} mixPosition={audio.position}/>}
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
