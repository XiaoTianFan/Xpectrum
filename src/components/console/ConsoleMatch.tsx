import { useEffect, useMemo, useRef, useState } from 'react';
import { AudioLines, Pause, Play } from 'lucide-react';
import { SearchFields } from '../TimeMatch';
import { MatchWaveformLane } from '../MatchWaveforms';
import '../matchLoudness.css';
import { exactSearch, type Search } from '../../lib/processors/alignment';
import { timecode } from '../../lib/console/model';
import {
  auditionProject,
  findClipMatches,
  matchedProject,
  matchInputs,
  matchPlan,
  type MatchResult,
} from '../../lib/console/clipMatch';
import { commit, session, setSession, setLaneTools } from '../../lib/console/session';
import {
  auditionConsole,
  toggleConsole as stopOrResume,
  seek,
  stopConsole,
  transport,
  useTransport,
} from '../../lib/console/transport';
import { Dialog } from './Controls';
import { adjust } from './desk';

type Plan = ReturnType<typeof matchPlan>;
const db = (gain: number) => (gain > 0 ? '+' : '') + gain.toFixed(1) + ' dB';
const offset = (n: number) => (n > 0 ? '+' : '') + (1000 * n).toFixed(1) + ' ms';

function PreviewPlot({ result, plan, cue }: { result: MatchResult; plan: Plan; cue: (seconds: number) => void }) {
  const timeline = plan.timeline;
  const cursor = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!timeline) return;
    const tick = () => {
      const seconds = transport().seconds - plan.shift;
      const at = Math.max(0, Math.min(seconds, timeline.duration));
      if (cursor.current) cursor.current.style.left = (at / timeline.duration) * 100 + '%';
      if (input.current) input.current.value = String(at);
    };
    tick();
    return useTransport.subscribe(tick);
  }, [plan.shift, timeline]);
  if (!timeline || timeline.lanes.length < 2) return null;
  return (
    <figure className="match-waveforms">
      <figcaption>
        <span>Matched passages</span>
        {timeline.lanes.some((l) => l.pins.length > 0) && <span>Stretch pins</span>}
        <strong>
          {timecode(plan.shift, true)} – {timecode(plan.shift + timeline.duration, true)}
        </strong>
      </figcaption>
      <div className="match-lanes">
        {timeline.lanes.map((lane) => {
          const item = result.inputs.find((t) => t.id === lane.id);
          return (
            <div key={item.id}>
              <b style={{ color: item.color }}>{item.id}</b>
              <MatchWaveformLane lane={lane} duration={timeline.duration} color={item.color} label={item.label} />
            </div>
          );
        })}
        <div className="match-cursor" ref={cursor} />
        <input
          type="range"
          aria-label="Match preview position"
          ref={input}
          min={0}
          max={timeline.duration}
          step="any"
          defaultValue={0}
          onChange={(e) => cue(plan.shift + e.currentTarget.valueAsNumber)}
        />
      </div>
    </figure>
  );
}

export function ConsoleMatch() {
  const [s] = useState(session);
  const inputs = useMemo(() => matchInputs(s.project, s.library), [s]);
  const [reference, referenceTo] = useState(
    () =>
      inputs.find((t) => t.clip.id === s.selected[0])?.id ??
      inputs.find((t) => t.clip.track === s.track)?.id ??
      inputs[0].id,
  );
  const [included, include] = useState(
    () => new Set(inputs.filter((t) => s.selected.length < 2 || s.selected.includes(t.clip.id)).map((t) => t.id)),
  );
  const [mode, choose] = useState<'time' | 'loudness'>('time');
  const [options, configure] = useState<Search>(exactSearch);
  const [chosen, chooseMatch] = useState<Record<number, number>>({});
  const [result, setResult] = useState<MatchResult>();
  const [error, setError] = useState('');
  const [progress, setProgress] = useState<number>();
  const job = useRef<AbortController>();
  const phase = useTransport((s) => s.phase);
  const playing = phase === 'playing' || phase === 'preparing';
  const [original] = useState(() => transport().seconds);
  const [listen, only] = useState(0);
  const [after, setAfter] = useState(true);
  const applied = useRef(false);
  const position = useRef<number>();
  const busy = progress !== undefined;
  const loud = mode === 'loudness';
  const [plan, issue] = useMemo((): [Plan | undefined, string] => {
    if (!result) return [undefined, ''];
    try {
      return [matchPlan(result, chosen, s.library), ''];
    } catch (e) {
      return [undefined, (e as Error).message];
    }
  }, [s.library, result, chosen]);
  const ready = !!plan?.changes.size;
  const close = () => adjust({ matching: false });
  const reset = (clear = true) => {
    job.current?.abort();
    job.current = undefined;
    setProgress(undefined);
    setError('');
    stopConsole();
    position.current = undefined;
    if (clear) {
      setResult(undefined);
      chooseMatch({});
      only(0);
      setAfter(true);
    }
  };
  useEffect(() => {
    return () => {
      job.current?.abort();
      stopConsole();
      if (!applied.current) seek(original);
    };
  }, [original]);
  async function scan() {
    reset();
    const task = new AbortController();
    job.current = task;
    setProgress(0);
    try {
      const analysis = await findClipMatches(
        inputs.filter((t) => included.has(t.id)),
        s.library,
        reference,
        loud ? undefined : options,
        task.signal,
        (v) => {
          if (!task.signal.aborted) setProgress(Math.round(v * 100));
        },
      );
      if (!task.signal.aborted) setResult(analysis);
    } catch (e) {
      if (!task.signal.aborted) setError((e as Error).message || 'Comparison failed.');
    } finally {
      if (!task.signal.aborted) {
        job.current = undefined;
        setProgress(undefined);
      }
    }
  }
  function cue(time: number) {
    position.current = time;
    seek(time);
  }
  function preview(useAfter = after, solo = listen, at?: number) {
    if (!plan || !result) return;
    const ids = result.inputs.filter(
      (t) => (!solo || solo === t.id) && (t.id === reference || plan.changes.has(t.clip.id)),
    );
    const subset = new Set<string>(ids.map((t) => t.clip.id));
    const audible = auditionProject(s.project, subset, useAfter ? plan.changes : new Map());
    const first = !useAfter ? Math.min(...ids.map((t) => t.clip.start)) : plan.first;
    auditionConsole(audible, at ?? position.current ?? first);
    position.current = undefined;
  }
  function compare(useAfter: boolean, id: number) {
    setAfter(useAfter);
    only(id);
    if (playing) preview(useAfter, id, transport().seconds);
    else {
      position.current = undefined;
      stopConsole();
    }
  }
  function apply() {
    if (!ready) return;
    if (session().project !== s.project || session().library !== s.library) {
      setError('The session changed. Reopen Match to compare the current clips.');
      return;
    }
    stopConsole();
    const next = matchedProject(s.project, plan.changes);
    commit(loud ? 'Match clip loudness' : 'Align clips', () => next);
    const main = inputs.find((t) => plan.offsets[t.id]?.map) ?? inputs.find((t) => plan.changes.has(t.clip.id));
    if (main) setSession({ selected: [main.clip.id], track: main.clip.track });
    if (plan.timeline?.lanes.some((l) => l.pins.length)) {
      for (const input of inputs) {
        if (plan.offsets[input.id]?.map)
          setLaneTools(input.clip.track, { mode: 'stretch', stretchClip: input.clip.id });
      }
      adjust({ reveal: main?.clip.track, regionTool: false });
    }
    applied.current = true;
    seek(plan.first);
    close();
  }
  return (
    <Dialog
      title="Match clips"
      icon={<AudioLines />}
      close={close}
      className="match-clips"
      footer={
        <>
          <button
            className="desk-button"
            disabled={!busy && included.size < 2}
            onClick={() => (busy ? reset() : void scan())}
          >
            {busy ? 'Stop · ' + progress + '%' : loud ? 'Measure levels' : 'Find matches'}
          </button>
          <button className="desk-button desk-primary" disabled={!ready || busy} onClick={apply}>
            {loud ? 'Match clip gain' : 'Align clips'}
          </button>
        </>
      }
    >
      <div className="match-views" role="group" aria-label="Match type">
        <button
          aria-pressed={!loud}
          onClick={() => {
            reset();
            choose('time');
          }}
        >
          Time alignment
        </button>
        <button
          aria-pressed={loud}
          onClick={() => {
            reset();
            choose('loudness');
          }}
        >
          Loudness
        </button>
      </div>
      <fieldset>
        <label>
          Reference clip
          <select
            value={reference}
            onChange={(e) => {
              reset();
              referenceTo(+e.target.value);
              include(new Set([...included, +e.target.value]));
            }}
          >
            {inputs.map((t) => (
              <option value={t.id} key={t.id}>
                {t.id} · {t.label} at {timecode(t.clip.start, true)}
              </option>
            ))}
          </select>
        </label>
        <div className="match-clips-list">
          {inputs.map((t) => {
            const item = result?.choices?.[t.id];
            const ref = t.id === reference;
            const n = result?.loudness?.[t.id];
            const found = plan?.offsets[t.id];
            const change = plan?.changes.get(t.clip.id);
            return (
              <div className="match-clip" key={t.id}>
                <label>
                  <input
                    type="checkbox"
                    checked={ref || included.has(t.id)}
                    disabled={ref}
                    onChange={(e) => {
                      reset();
                      const next = new Set(included);
                      if (e.target.checked) next.add(t.id);
                      else next.delete(t.id);
                      include(next);
                    }}
                  />
                  <b style={{ color: t.color }}>{t.id}</b>
                  <span title={s.library.get(t.clip.source).name}>{t.label}</span>
                  <small>{timecode(t.clip.start, true)}</small>
                </label>
                {ref ? (
                  <strong>Ref{n != null ? ' · ' + n.toFixed(1) + ' LUFS' : ''}</strong>
                ) : loud && n != null ? (
                  <strong>
                    {n.toFixed(1)} LUFS{change ? ' · ' + db(change.gain - t.clip.gain) : ''}
                  </strong>
                ) : item?.length > 1 ? (
                  <select
                    aria-label={'Alignment choice · ' + t.label}
                    value={chosen[t.id] ?? 0}
                    onChange={(e) => {
                      reset(false);
                      chooseMatch({ ...chosen, [t.id]: +e.target.value });
                    }}
                  >
                    {item.map((c, i) => (
                      <option key={i} value={i}>
                        {offset(-c.seconds)} · {Math.round(c.score * 100)}%
                      </option>
                    ))}
                  </select>
                ) : found ? (
                  <strong>
                    {offset(-found.seconds)} · {Math.round(found.score * 100)}%
                  </strong>
                ) : included.has(t.id) && result ? (
                  <small>{loud ? 'No level' : 'No match'}</small>
                ) : null}
              </div>
            );
          })}
        </div>
        {!loud ? (
          <div className="time-fields">
            <SearchFields
              options={options}
              set={(patch) => {
                reset();
                configure({ ...options, ...patch });
              }}
            />
          </div>
        ) : (
          <p className="studio-note">
            Compare integrated LUFS of the trimmed clips with their clip gain. Channel strips, automation and fades
            remain independent.
          </p>
        )}
      </fieldset>
      {included.size < 2 && <p className="studio-note">Include another clip to compare with the reference.</p>}
      {result && plan && ready && (
        <>
          <PreviewPlot result={result} plan={plan} cue={cue} />
          <div className="match-audition">
            <button
              className="desk-button desk-primary"
              aria-label={playing ? 'Pause preview' : 'Play preview'}
              onClick={() => {
                if (playing || phase === 'paused') stopOrResume();
                else preview();
              }}
            >
              {playing ? <Pause size={16} /> : <Play size={16} />}
              {playing ? 'Pause' : 'Play'}
            </button>
            <button className="desk-button" aria-pressed={!after} onClick={() => compare(false, listen)}>
              Before
            </button>
            <button className="desk-button" aria-pressed={after} onClick={() => compare(true, listen)}>
              After
            </button>
            <select aria-label="Audition clips" value={listen} onChange={(e) => compare(after, +e.target.value)}>
              <option value={0}>Together</option>
              {result.inputs
                .filter((t) => t.id === reference || plan.changes.has(t.clip.id))
                .map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.id} · {t.label}
                  </option>
                ))}
            </select>
          </div>
          {!!plan.timeline && (
            <p className="studio-note">
              Offsets are relative to the reference.{' '}
              {plan.origin > inputs.find((t) => t.id === reference).clip.start
                ? 'The reference moves later to keep the lead-in. '
                : ''}
              Unmatched clips keep their positions.
            </p>
          )}
          {plan.varispeed && (
            <p className="studio-note">
              Varispeed clips keep their speed-based pitch. Additional stretching will change their pitch. For timing
              shifts alone, use a fixed offset.
            </p>
          )}
          {plan.limited && <p className="studio-note">Some clip gains reached the available range of −90 to +12 dB.</p>}
        </>
      )}
      {result && !ready && !issue && (
        <p role="status">
          {loud
            ? 'No other clip has measurable loudness.'
            : 'No match found. Try widening the search or reducing the minimum fit.'}
        </p>
      )}
      {(issue || error) && <p role="alert">{issue || error}</p>}
    </Dialog>
  );
}
