import { useEffect, useMemo, useRef, useState } from 'react';
import { Download, X } from 'lucide-react';
import { ExportAudition } from '../ExportAudition';
import { ExportName, ExportType, useExportFile } from '../ExportFile';
import { MASTER, dB, faderLabel, timecode, type Project } from '../../lib/console/model';
import { planMixdown, selectedSpan } from '../../lib/console/mixdown';
import { useConsole } from '../../lib/console/session';
import { mixRate, transport } from '../../lib/console/transport';
import { popup } from '../../lib/console/actions';
import type { Adjustment } from '../../lib/export/mixLevels';
import { convertedFrames } from '../../lib/dsp/resample';
import { pcmHeader, type ExportOptions } from '../../lib/export/pcm';
import { useMixdown, type LevelReport } from './useMixdown';
import '../exportDialog.css';
import './mixdown.css';

const none = [];
const close = () => popup(null);
const number = (s: string) => (s.trim() === '' ? NaN : Number(s));
const seconds = (n: number) => String(+n.toFixed(6));
const kinds = { master: 'Master', audio: 'Audio', instrument: 'Instruments', bus: 'Buses', aux: 'Aux returns' };
const tails = [1, 2, 5, 10, 20, 30];
type Scope = 'all' | 'range' | 'region' | 'clips' | 'video' | 'custom';
type Tail = 'auto' | 'custom' | number;
function tailChoice(value: Project['tail']): Tail {
  return value === 'auto' || value === 0 || tails.includes(value) ? value : 'custom';
}

function PeakReport({ report }: { report: LevelReport }) {
  if (!report.before) return <p role="status">The selected output is silent. No gain applied.</p>;
  return (
    <p role="status" className="mix-level-report">
      {dB(report.before).toFixed(2)} → {dB(report.before * report.gain).toFixed(2)} {report.unit}
      {' · '}
      {faderLabel(dB(report.gain))} dB gain
    </p>
  );
}

function LevelControl({
  level,
  setLevel,
  report,
}: {
  level: Adjustment;
  setLevel: (change: Partial<Adjustment>) => void;
  report?: LevelReport;
}) {
  const normal = level.mode === 'sample' || level.mode === 'true';
  const unit = level.mode === 'sample' ? 'dBFS' : level.mode === 'true' ? 'dBTP' : 'dB';
  return (
    <>
      <div className={level.mode === 'off' ? '' : 'mix-level'}>
        <label>
          Output level
          <select value={level.mode} onChange={(e) => setLevel({ mode: e.target.value as Adjustment['mode'] })}>
            <option value="off">Keep mix level</option>
            <option value="gain">Adjust gain</option>
            <option value="sample">Normalize sample peak</option>
            <option value="true">Normalize true peak</option>
          </select>
        </label>
        {level.mode !== 'off' && (
          <label>
            {normal ? 'Target' : 'Gain'} ({unit})
            <input
              type="number"
              required
              value={Number.isFinite(level.level) ? level.level : ''}
              min={-60}
              max={normal ? 0 : 24}
              step={0.1}
              onChange={(e) => setLevel({ level: e.currentTarget.valueAsNumber })}
            />
          </label>
        )}
      </div>
      {normal && (
        <label className="mix-check">
          <input
            type="checkbox"
            checked={level.reduceOnly}
            onChange={(e) => setLevel({ reduceOnly: e.target.checked })}
          />
          Only reduce gain
        </label>
      )}
      {report && <PeakReport report={report} />}
    </>
  );
}

export function Mixdown() {
  const dialog = useRef<HTMLDialogElement>(null);
  const { project, library, selected, region, title, duration } = useConsole();
  const [playhead] = useState(() => transport().seconds);
  const [channel, setChannel] = useState(MASTER);
  const [initialRate] = useState(mixRate);
  const [rate, setRate] = useState(initialRate);
  const [scope, setScope] = useState<Scope>('all');
  const [start, setStart] = useState('0');
  const [end, setEnd] = useState(() => seconds(duration));
  const [tail, setTail] = useState<Tail>(() => tailChoice(project.tail));
  const [extra, setExtra] = useState(() => String(typeof project.tail === 'number' && project.tail ? project.tail : 1));
  const [automation, readAutomation] = useState(true);
  const [ignoreMuteSolo, ignore] = useState(false);
  const [name, rename] = useState<string>();
  const [levelMode, setLevelMode] = useState<Adjustment['mode']>('off');
  const [manual, setManual] = useState(0);
  const [target, setTarget] = useState(-1);
  const [reduceOnly, attenuate] = useState(false);
  const [movie, toggle] = useState(false);
  const [picture, pick] = useState<number>();
  const [options, setOptions] = useState<ExportOptions>({
    format: 'wav',
    scope: 'all',
    depth: 32,
    channel: 'source',
    rate,
    bitrate: 256,
  });
  const filename =
    name ?? ((channel === MASTER ? title : project.tracks.find((t) => t.id === channel)?.name) || 'Mix') + '-xpectrum';
  const clips = useMemo(() => selectedSpan(project, library, selected), [project, library, selected]);
  const videos = project.videos?.filter((lane) => library.get(lane.source)?.video) ?? [];
  const lane = videos.find((v) => v.source === picture) ?? videos.find((v) => v.enabled) ?? videos[0];
  const choice = useMemo(
    () => ({
      all: undefined,
      range: project.range,
      region,
      clips,
      video: lane ? { start: lane.start, end: lane.start + lane.length } : undefined,
      custom: { start: number(start), end: number(end) },
    }),
    [project.range, region, clips, lane, start, end],
  );
  const range = choice[scope];

  function choose(next: Scope) {
    if (next === 'custom' && scope !== 'custom') {
      setStart(seconds(range?.start ?? 0));
      setEnd(seconds(range?.end ?? (job?.through / rate || duration)));
    }
    setScope(next);
    setTail(next === 'all' ? tailChoice(project.tail) : 0);
  }
  function setMovie(next: boolean) {
    if (movie === next) return;
    toggle(next);
    if (next) {
      // Keep a user's explicit range whenever it fits the selected picture.
      const span = choice.video;
      if (!range || !span || range.start < span.start || range.end > span.end) choose('video');
    } else if (scope === 'video') choose('all');
  }
  function renderRate(value: number) {
    if (options.format !== 'mp3' && options.rate === rate) update({ rate: value });
    setRate(value);
  }
  function update(change: Partial<ExportOptions>) {
    setOptions((input) => ({ ...input, ...change }));
  }
  const file = useExportFile({ sampleRate: rate, channels: 2 }, options, update, movie);
  const level = useMemo<Adjustment>(
    () => ({
      mode: levelMode,
      level: levelMode === 'gain' ? manual : target,
      reduceOnly,
    }),
    [levelMode, manual, target, reduceOnly],
  );
  const setLevel = (change: Partial<Adjustment>) => {
    if (change.mode) setLevelMode(change.mode);
    if (change.level !== undefined) (levelMode === 'gain' ? setManual : setTarget)(change.level);
    if (change.reduceOnly !== undefined) attenuate(change.reduceOnly);
  };
  const { job, invalid } = useMemo(() => {
    if (movie && !lane) return { invalid: 'Relink a picture in the timeline first.' };
    if (scope !== 'all' && !range) return { invalid: 'Choose a range in this session.' };
    try {
      return {
        job: planMixdown(project, library, {
          channel,
          rate,
          automation,
          ignoreMuteSolo,
          tail: tail === 'custom' ? number(extra) : tail,
          scope: range,
          video: movie ? lane : undefined,
        }),
      };
    } catch (error) {
      return { invalid: (error as Error).message };
    }
  }, [movie, lane, scope, range, project, library, channel, rate, automation, ignoreMuteSolo, tail, extra]);
  const { run, cancel, prepare, progress, previewing, setPreviewing, download, error, report } = useMixdown(
    job,
    library,
    file.render,
    level,
    file.movieFormat,
    filename,
    dialog,
  );
  const busy = !!progress;
  const normal = levelMode === 'sample' || levelMode === 'true';
  let issue = invalid;
  if (levelMode !== 'off' && (!Number.isFinite(level.level) || level.level < -60 || level.level > (normal ? 0 : 24)))
    issue = normal ? 'Enter a peak target from −60 to 0 dB.' : 'Enter an output gain from −60 to +24 dB.';
  const time = job?.duration ?? 0;
  let bytes = (time * file.bitrate * 1000) / 8;
  if (!file.compressed && !movie && job) {
    try {
      bytes = pcmHeader(
        convertedFrames(job.end - job.first, rate / file.rate),
        file.channels,
        file.rate,
        file.depth,
        file.format === 'aiff',
      ).size;
    } catch (e) {
      issue = (e as Error).message;
    }
  }
  const size = bytes < 1e6 ? Math.ceil(bytes / 1000) + ' KB' : (bytes / 1e6).toFixed(1) + ' MB';
  const position = job ? playhead - job.first / rate : 0;
  const rates = [...new Set([44100, 48000, 88200, 96000, initialRate])].sort((a, b) => a - b);
  useEffect(() => {
    const el = dialog.current;
    el.showModal();
    return () => el.close();
  }, []);
  return (
    <dialog
      className="export-dialog mix-dialog"
      aria-labelledby="mixdown-title"
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault();
        if (busy) cancel();
        else close();
      }}
      onClick={(e) => {
        if (e.target === dialog.current && !busy) close();
      }}
    >
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (download) close();
          else if (filename.trim() && !issue) void run();
        }}
      >
        <header>
          <h2 id="mixdown-title">Mixdown</h2>
          <button type="button" aria-label="Close mixdown" onClick={close}>
            <X size={19} />
          </button>
        </header>
        <div className="export-scroll">
          <fieldset disabled={busy}>
            {!!videos.length && <ExportType movie={movie} select={setMovie} />}
            <div className="mix-columns">
              <section className="mix-source" aria-label="Mix source">
                <h3>Mix source</h3>
                <label>
                  Channel
                  <select value={channel} onChange={(e) => setChannel(e.target.value)}>
                    {Object.entries(kinds).map(([kind, title]) => {
                      const tracks = project.tracks.filter((t) => t.kind === kind);
                      if (!tracks.length) return null;
                      return (
                        <optgroup key={kind} label={title}>
                          {tracks.map((t) => (
                            <option key={t.id} value={t.id}>
                              {t.name}
                            </option>
                          ))}
                        </optgroup>
                      );
                    })}
                  </select>
                </label>
                {movie && (
                  <label>
                    Picture
                    <select
                      value={lane?.source}
                      onChange={(e) => {
                        pick(+e.target.value);
                        choose('video');
                      }}
                    >
                      {videos.map((v) => (
                        <option key={v.source} value={v.source}>
                          {library.get(v.source).name}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <label>
                  Range
                  <select value={scope} onChange={(e) => choose(e.target.value as Scope)}>
                    <option value="all">Entire timeline</option>
                    <option value="range" disabled={!project.range}>
                      Playback range
                    </option>
                    <option value="region" disabled={!region}>
                      Edit region · time only
                    </option>
                    <option value="clips" disabled={!clips}>
                      Selected clips · time span
                    </option>
                    {lane && <option value="video">Picture span</option>}
                    <option value="custom">Custom range</option>
                  </select>
                </label>
                {scope === 'custom' ? (
                  <div className="export-pair">
                    <label>
                      Start (s)
                      <input
                        type="number"
                        min={0}
                        step="any"
                        value={start}
                        onChange={(e) => setStart(e.target.value)}
                      />
                    </label>
                    <label>
                      End (s)
                      <input type="number" min={0} step="any" value={end} onChange={(e) => setEnd(e.target.value)} />
                    </label>
                  </div>
                ) : (
                  range && (
                    <p className="mix-bounds">
                      {timecode(range.start, true)} – {timecode(range.end, true)}
                      <button type="button" onClick={() => choose('custom')}>
                        Adjust
                      </button>
                    </p>
                  )
                )}
                <div className="export-pair">
                  <label>
                    Render rate
                    <select value={rate} onChange={(e) => renderRate(+e.target.value)}>
                      {rates.map((r) => (
                        <option value={r} key={r}>
                          {r / 1000} kHz
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Effect tails
                    <select
                      value={tail}
                      onChange={(e) =>
                        setTail(
                          e.target.value === 'auto' || e.target.value === 'custom' ? e.target.value : +e.target.value,
                        )
                      }
                    >
                      <option value="auto">Automatic</option>
                      <option value={0}>{scope === 'all' ? 'Trim to clips' : 'Exact range'}</option>
                      {tails.map((n) => (
                        <option key={n} value={n}>
                          Add {n} s
                        </option>
                      ))}
                      <option value="custom">Custom</option>
                    </select>
                  </label>
                </div>
                {tail === 'custom' && (
                  <label>
                    Tail length (s)
                    <input
                      type="number"
                      min={0}
                      max={60}
                      step="any"
                      value={extra}
                      onChange={(e) => setExtra(e.target.value)}
                    />
                  </label>
                )}
                <div className="mix-switches">
                  <label className="mix-check">
                    <input type="checkbox" checked={automation} onChange={(e) => readAutomation(e.target.checked)} />
                    Read automation
                  </label>
                  <label className="mix-check">
                    <input type="checkbox" checked={ignoreMuteSolo} onChange={(e) => ignore(e.target.checked)} />
                    Ignore channel mute and solo
                  </label>
                </div>
                <p>Post-fader audio includes inserts. Monitor volume and the metronome stay out of the file.</p>
                {rate !== file.rate && (
                  <p>
                    Mix at {rate / 1000} kHz, then convert to {file.rate / 1000} kHz for this file.
                  </p>
                )}
              </section>
              <section className="mix-output" aria-label="Output file">
                <h3>Output file</h3>
                <ExportName name={filename} format={file.format} rename={rename} />
                {file.controls}
                {file.ditherControls}
                <LevelControl level={level} setLevel={setLevel} report={report} />
                {normal && file.compressed && <p>Normalization runs before compression. Decoded peaks may differ.</p>}
              </section>
            </div>
            {!busy && !issue && (
              <ExportAudition
                audio={prepare}
                options={file.render}
                selections={none}
                compressed={
                  file.format === 'mp3' || file.format === 'mp4' || file.format === 'webm' ? file.format : undefined
                }
                mixPosition={position >= 0 && position < time ? position : 0}
                onPreparing={setPreviewing}
              />
            )}
          </fieldset>
        </div>
        {(issue || error) && (
          <p className="mix-issue" role="alert">
            {issue || error}
          </p>
        )}
        {!!download?.saturated && (
          <p className="mix-warning" role="status">
            {download.saturated.toLocaleString()} samples clipped. Lower output gain or use 32-bit float.
          </p>
        )}
        <footer>
          {busy ? (
            <>
              <div className="mix-progress" role="status">
                {progress.label} · {progress.percent}%
                <progress aria-label={progress.label} max={100} value={progress.percent} />
              </div>
              <button
                type="button"
                key="cancel"
                onClick={(e) => {
                  e.preventDefault();
                  cancel();
                }}
              >
                Cancel
              </button>
            </>
          ) : (
            <>
              {download ? (
                <a href={download.url} download={download.filename}>
                  Download again
                </a>
              ) : (
                <span>
                  {time.toFixed(2)} s · {file.channels === 2 ? 'Stereo' : 'Mono'} ·{' '}
                  {movie ? file.format.toUpperCase() : '≈ ' + size}
                </span>
              )}
              <button type="submit" disabled={!download && (!filename.trim() || !!issue || previewing)}>
                {download ? (
                  'Done'
                ) : (
                  <>
                    <Download size={16} />
                    Render and export
                  </>
                )}
              </button>
            </>
          )}
        </footer>
      </form>
    </dialog>
  );
}
