import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpRight, BookOpen, FileText, Film, Image, Pause, Play } from 'lucide-react';
import { popup } from '../../lib/console/actions';
import { demo } from '../../lib/console/demo';
import { hasScore, originals, score, scoreId, studies, studyLead, studyTime } from '../../lib/console/demoScore';
import { bpmAt, pulse } from '../../lib/console/tempo';
import { noteBounds } from '../../lib/console/midiNotes';
import { clipLength, timecode, type Track } from '../../lib/console/model';
import { session, setLaneTools, setSession, useConsole } from '../../lib/console/session';
import { seek, toggleConsole, transport, useTransport } from '../../lib/console/transport';
import { Dialog } from './Controls';
import { toggleTempo } from './TempoTrack';
import {
  adjust,
  automate,
  editDevicePanel,
  expandTrack,
  focusClip,
  framePassage,
  inspect,
  showPiano,
  zoom,
} from './desk';
import './demoGuide.css';

type Cue = (typeof score)[number] | (typeof studies)[number];

function playable(cue: Cue, track: Track | undefined) {
  if (!track) return false;
  switch (cue.view) {
    case 'resonator':
      return true;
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
    adjust({ pane: 'timeline', reveal: undefined, regionTool: false });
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
    framePassage(clip.start, clipLength(clip, session().library));
    return;
  }
  if (cue.view === 'resonator') {
    inspect(id, 'Inserts', 'resonator');
  } else if (cue.view === 'automation') {
    automate(id, cue.lane);
    const at = time ?? transport().seconds;
    const end = session().project.markers.find((m) => m.time > at + 1)?.time ?? session().duration;
    framePassage(at, Math.min(90, Math.max(12, end - at)));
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
      <a
        className="score-reference score-booklet"
        href="/demo/Listening-score.pdf"
        target="_blank"
        rel="noopener"
        aria-label="Listening score (PDF, opens in a new tab)"
      >
        Listening score <ArrowUpRight size={14} />
      </a>
      <span>
        Remix<span> in Media to sound</span>
      </span>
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

// Read the project's live tempo map. Scrub visually during a drag, then
// seek once on release. Do not repeatedly rebuild 32 strips of playback.
function ScoreClock({ scrub }: { scrub: (value: number) => void }) {
  const project = useConsole((s) => s.project);
  const duration = useConsole((s) => s.duration);
  const time = useTransport((s) => Math.floor(s.seconds * 5) / 5);
  const phase = useTransport((s) => s.phase);
  const progress = useTransport((s) => (s.phase === 'preparing' ? Math.round(s.progress * 100) : 0));
  const drag = useRef<number>();
  const [pending, setPending] = useState<number>();
  const durationSafe = Math.max(1, duration);
  const t = Math.min(durationSafe, pending ?? time);
  const bpm = Math.round(bpmAt(pulse(project), t));
  const path = useMemo(() => {
    const pts = project.tempo?.length ? project.tempo : [{ time: 0, bpm: project.bpm, shape: 'step' }];
    const high = Math.max(120, ...pts.map((p) => p.bpm));
    const y = (b: number) => 31 - (27 * b) / high;
    let d = 'M0 ' + y(pts[0].bpm);
    for (let i = 1; i < pts.length; i++) {
      const x = (400 * pts[i].time) / durationSafe;
      if (pts[i - 1].shape === 'step') d += ' H' + x;
      d += ' L' + x + ' ' + y(pts[i].bpm);
    }
    return d + ' H400';
  }, [project.tempo, project.bpm, durationSafe]);
  const endDrag = (apply: boolean) => {
    if (drag.current != null && apply) scrub(drag.current);
    drag.current = undefined;
    setPending(undefined);
  };
  const label = timecode(t) + ' · ' + bpm + ' BPM';
  return (
    <>
      <div className="score-curve" title={'Tempo · ' + label}>
        <svg viewBox="0 0 400 32" preserveAspectRatio="none" aria-hidden="true">
          <path d={path + ' V32 H0 Z'} fill="currentColor" opacity=".1" />
          {project.markers.map((m) => (
            <path
              key={m.id}
              d={'M' + (400 * m.time) / durationSafe + ' 1v31'}
              stroke="currentColor"
              opacity=".28"
              vectorEffect="non-scaling-stroke"
            />
          ))}
          <path d={path} stroke="currentColor" strokeWidth="1.5" fill="none" vectorEffect="non-scaling-stroke" />
        </svg>
        <i aria-hidden="true" style={{ left: (100 * t) / durationSafe + '%' }} />
        <input
          type="range"
          step={0.1}
          min={0}
          max={durationSafe}
          value={t}
          aria-label="Demo position"
          aria-valuetext={label}
          disabled={!duration}
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            drag.current = t;
          }}
          onChange={(e) => {
            const value = e.currentTarget.valueAsNumber;
            if (drag.current == null) scrub(value);
            else {
              drag.current = value;
              setPending(value);
            }
          }}
          onPointerUp={() => endDrag(true)}
          onPointerCancel={() => endDrag(false)}
          onLostPointerCapture={() => endDrag(false)}
          onBlur={() => endDrag(false)}
        />
      </div>
      <span className="score-readout">
        {phase === 'preparing' ? 'Preparing ' + progress + '%' : timecode(t) + ' / ' + timecode(duration)}
        <small>{bpm} BPM</small>
      </span>
    </>
  );
}

function Guide({ close }: { close: () => void }) {
  const project = useConsole((s) => s.project);
  const duration = useConsole((s) => s.duration);
  const phase = useTransport((s) => s.phase);
  const playing = phase === 'playing' || phase === 'preparing';
  const cues = useMemo(
    () =>
      project.markers.flatMap((marker) => {
        const index = score.findIndex((_, i) => marker.id === scoreId(i + 1));
        if (index === -1) return [];
        const time = studyTime(project, index);
        return [{ marker, index, cue: score[index], study: time == null ? undefined : studies[index], time }];
      }),
    [project],
  );
  const active = useTransport((s) => cues.reduce((last, { marker }, i) => (marker.time <= s.seconds ? i : last), -1));
  const current = cues[active];
  const variation = useTransport((s) => current?.time != null && s.seconds >= current.time - studyLead);
  // Use the score index even if markers have been moved or removed.
  const passage =
    current && (current.index || variation) ? '#' + (current.index + 1) + (variation ? '/variation' : '') : '';
  const list = useRef<HTMLOListElement>(null);
  const revealCurrent = () => {
    // Recent Chromium returns a Promise here. An effect must return
    // either nothing or a cleanup function, including when the guide closes.
    void list.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' });
  };
  // Show where we are when opening or scrubbing, without pulling a
  // reader away from another cue as playback crosses a movement boundary.
  useLayoutEffect(revealCurrent, []);
  function scrub(value: number) {
    seek(value);
    requestAnimationFrame(revealCurrent);
  }
  function route(cue: Cue, time?: number) {
    const track = project.tracks.find((t) => t.id === scoreId(cue.track));
    if (!playable(cue, track)) return null;
    return (
      <button
        className="score-route"
        onClick={() => {
          close();
          // Inspect the sound currently playing without restarting its phrase.
          const here = transport().seconds;
          const preserve =
            cue.view === 'resonator' &&
            playing &&
            time != null &&
            here >= time &&
            !project.markers.some((m) => m.time > time && m.time <= here);
          explore(cue, track, preserve ? undefined : time);
        }}
      >
        {cue.action} <ArrowUpRight size={14} />
      </button>
    );
  }
  function listen(time: number) {
    seek(Math.max(0, time));
    if (!playing) toggleConsole();
  }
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
        <ScoreClock scrub={scrub} />
        <a
          className="score-reference"
          href={demo.player + passage}
          target="_blank"
          rel="noopener"
          title="Listen without running the mixer in Studio"
          aria-label="Original mix (opens in a new tab)"
          onClick={() => {
            if (playing) toggleConsole();
          }}
        >
          Original mix <ArrowUpRight size={14} />
        </a>
      </div>
      <ol ref={list}>
        {cues.map(({ marker, cue, study, time }, i) => {
          return (
            <li key={marker.id} aria-current={i === active ? 'step' : undefined}>
              <button
                className="score-seek"
                aria-label={'Play ' + marker.name}
                title={'Play from ' + timecode(marker.time)}
                onClick={() => listen(marker.time)}
              >
                <span>
                  <Play size={12} fill="currentColor" />
                  {timecode(marker.time)}
                </span>
                <strong>{marker.name}</strong>
              </button>
              {route(cue, active === i ? undefined : marker.time)}
              <p>{study?.line ?? cue.line}</p>
              {study && (
                <>
                  <button
                    className="score-seek score-study"
                    aria-label={'Play ' + study.title}
                    title={'Play from ' + timecode(Math.round(time))}
                    onClick={() => listen(time - studyLead)}
                  >
                    <span>
                      <Play size={11} fill="currentColor" />
                      {timecode(Math.round(time))}
                    </span>
                    {study.title}
                  </button>
                  {route(study, Math.max(0, time - studyLead))}
                </>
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
