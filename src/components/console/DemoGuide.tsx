import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, BookOpen, FileText, Film, Image, Pause, Play } from 'lucide-react';
import { popup } from '../../lib/console/actions';
import { demo } from '../../lib/console/demo';
import { hasScore, originals, score, scoreId } from '../../lib/console/demoScore';
import { noteBounds } from '../../lib/console/midiNotes';
import { timecode, type Track } from '../../lib/console/model';
import { session, setLaneTools, setSession, useConsole } from '../../lib/console/session';
import { seek, toggleConsole, transport, useTransport } from '../../lib/console/transport';
import { Dialog } from './Controls';
import { toggleTempo } from './TempoTrack';
import { adjust, automate, editDevicePanel, expandTrack, focusClip, showPiano, zoom } from './desk';
import './demoGuide.css';

type Cue = (typeof score)[number];

function playable(cue: Cue, track: Track | undefined) {
  if (!track) return false;
  switch (cue.view) {
    case 'melody':
    case 'sequence':
      return !!track.midiDevices?.[cue.view];
    case 'instrument':
    case 'piano':
      return !!track.instrument?.sampler;
    case 'tempo':
      return !!session().project.tempo;
    case 'automation':
      return !!track.mix.curves[cue.lane]?.length;
    case 'stretch':
      return session().project.clips.some((c) => c.id === scoreId(cue.clip) && c.track === track.id && c.warp);
  }
}

// Reveal the original lane or device. Edits stay audible in the mix
// and use the session's normal undo history.
function explore(cue: Cue, track: Track, time?: number) {
  const { id } = track;
  if (cue.view === 'tempo') {
    if (session().project.tempoHidden) toggleTempo(true);
    adjust({ pane: 'both', reveal: undefined, regionTool: false });
    if (time != null) seek(time);
    zoom(1);
    requestAnimationFrame(() => document.querySelector('.arrange-scroll')?.scrollTo({ top: 0 }));
    return;
  }
  expandTrack(id);
  setSession({ track: id, selected: [], pointSelection: undefined, region: undefined });
  adjust({ regionTool: false, showOutputs: true, reveal: id, revealPhrase: undefined, pane: 'both' });
  if (cue.view === 'stretch') {
    const clip = session().project.clips.find((c) => c.id === scoreId(cue.clip));
    if (!clip) return;
    focusClip(clip);
    setLaneTools(id, { mode: 'stretch', stretchClip: clip.id });
    seek(clip.start);
    zoom(14);
    return;
  }
  if (cue.view === 'automation') {
    automate(id, cue.lane);
    zoom(3);
  } else if (cue.view === 'piano') {
    const ids = new Set(cue.notes.map(scoreId));
    const notes = track.instrument.notes.filter((n) => ids.has(n.id));
    const phrase = notes.length ? noteBounds(notes) : undefined;
    if (phrase) time = phrase.first;
    showPiano(id, phrase);
  } else {
    if (cue.view === 'sequence' || cue.view === 'melody') time = track.midiDevices[cue.view].start;
    adjust({ bottom: 'inserts' });
    editDevicePanel(id, cue.view);
  }
  if (time != null) seek(time);
}

function Sources({ close }: { close: () => void }) {
  const job = useRef<AbortController>();
  const [loading, setLoading] = useState('');
  const [error, setError] = useState('');
  useEffect(() => () => job.current?.abort(), []);
  async function remix(source: (typeof originals)[number]) {
    const controller = (job.current = new AbortController());
    const { signal } = controller;
    setLoading(source.label);
    setError('');
    try {
      const response = await fetch('/demo/' + source.name, { signal, credentials: 'omit', redirect: 'error' });
      if (!response.ok || response.headers.get('content-type')?.includes('text/html')) throw Error();
      const file = new File([await response.blob()], source.name, { type: source.type });
      signal.throwIfAborted();
      close();
      popup('sonify', { files: [file], settings: source.settings });
    } catch {
      if (!signal.aborted) {
        setLoading('');
        setError('Couldn’t open the source. Check your connection and try again.');
      }
    }
  }
  return (
    <div className="score-sources">
      <span>Remix in Media to sound</span>
      <div>
        {originals.map((source, i) => {
          const Icon = [Image, Film, FileText][i];
          return (
            <button key={source.name} disabled={!!loading} onClick={() => void remix(source)} title={source.name}>
              <Icon size={16} />
              {loading === source.label ? 'Opening…' : source.label}
            </button>
          );
        })}
      </div>
      {error && <small role="alert">{error}</small>}
    </div>
  );
}

function Guide({ close }: { close: () => void }) {
  const project = useConsole((s) => s.project);
  const duration = useConsole((s) => s.duration);
  const phase = useTransport((s) => s.phase);
  const playing = phase === 'playing' || phase === 'preparing';
  const seconds = useTransport((s) => Math.floor(s.seconds));
  const cues = project.markers.flatMap((marker) => {
    const cue = score.find((_, i) => marker.id === scoreId(i + 1));
    return cue ? [{ marker, cue }] : [];
  });
  const active = useTransport((s) => cues.reduce((last, { marker }, i) => (marker.time <= s.seconds ? i : last), -1));
  const progress = useTransport((s) => (phase === 'preparing' ? Math.round(s.progress * 100) : 0));
  return (
    <Dialog
      title={demo.title}
      className="demo-guide"
      icon={<BookOpen />}
      close={close}
      footer={<Sources close={close} />}
    >
      <div className="score-player">
        <button
          aria-label={playing ? 'Pause demo' : 'Play demo'}
          onClick={() => {
            if (!playing && transport().seconds >= duration) seek(0);
            toggleConsole();
          }}
        >
          {playing ? <Pause size={16} fill="currentColor" /> : <Play size={16} fill="currentColor" />}
        </button>
        <progress aria-label="Demo position" value={seconds} max={duration || 1} />
        <span>
          {phase === 'preparing' ? 'Preparing ' + progress + '%' : timecode(seconds) + ' / ' + timecode(duration)}
        </span>
        <a
          className="score-reference"
          href={demo.originalMix}
          target="_blank"
          rel="noopener"
          title="Listen to the original mix in a new tab (MP3)"
          aria-label="Original mix (MP3, opens in a new tab)"
          onClick={() => {
            if (playing) toggleConsole();
          }}
        >
          Original mix <ArrowUpRight size={14} />
        </a>
      </div>
      <ol>
        {cues.map(({ marker, cue }, i) => {
          const track = project.tracks.find((t) => t.id === scoreId(cue.track));
          return (
            <li key={marker.id} aria-current={i === active ? 'step' : undefined}>
              <button
                className="score-seek"
                aria-label={'Play ' + marker.name}
                title={'Play from ' + timecode(marker.time)}
                onClick={() => {
                  seek(marker.time);
                  if (!playing) toggleConsole();
                }}
              >
                <span>
                  <Play size={12} fill="currentColor" />
                  {timecode(marker.time)}
                </span>
                <strong>{marker.name}</strong>
              </button>
              <p>{cue.line}</p>
              {playable(cue, track) && (
                <button
                  className="score-route"
                  onClick={() => {
                    close();
                    explore(cue, track, active === i ? undefined : marker.time);
                  }}
                >
                  {cue.action} <ArrowUpRight size={14} />
                </button>
              )}
            </li>
          );
        })}
      </ol>
    </Dialog>
  );
}

export function DemoGuide({ disabled }: { disabled: boolean }) {
  const enabled = useConsole((s) => hasScore(s.project));
  const [open, setOpen] = useState(false);
  if (!enabled) return null;
  return (
    <>
      <button
        type="button"
        className="desk-button guide-open"
        title="Demo guide"
        aria-label="Demo guide"
        aria-haspopup="dialog"
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        <BookOpen size={17} />
        <span>Guide</span>
      </button>
      {open && !disabled && <Guide close={() => setOpen(false)} />}
    </>
  );
}
