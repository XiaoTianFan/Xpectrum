import { tapAfterDrag } from './Controls';
import { useEffect, useRef, useState } from 'react';
import { AudioLines, Play, Square } from 'lucide-react';
import {
  modes,
  keyGroups,
  keyLayer,
  triggers,
  loops,
  padIndex,
  padPitch,
  sampleRange,
  type SamplerPatch,
  type SampleSource,
} from '../../lib/console/sampler';
import { clamp, type Track } from '../../lib/console/model';
import { noteName } from '../../lib/console/instrument';
import { useConsole } from '../../lib/console/session';
import {
  performanceState,
  performanceUpdate,
  usePerformance,
  noteOn,
  noteOff,
  releaseKeys,
  silenceKeys,
} from '../../lib/console/midiPerformance';
import { transport, useTransport, stopConsole, toggleConsole, seek } from '../../lib/console/transport';
import { type SampleAnalysis } from '../../lib/console/sampleAnalysis';
import { sampleJob } from '../../lib/console/sampleJobs';
import { triggerKeys, loopKeys } from '../../lib/console/samplerLanes';
import { useShallow } from 'zustand/react/shallow';
import { movesWindow, windowAt, type SampleWindow } from '../../lib/console/samplerWindow';
import { useLaneReading } from './laneReadout';
import { Choice, Numeric } from './PatternFields';
import { Dialog } from './Controls';
import { MidiKeyboard, MidiMessage, useComputerKeys } from './MidiKeyboard';
import { SamplerSource } from './SamplerSource';
import { SamplerSlices, useSliceTools } from './SamplerSlices';
import { SampleMap } from './SampleMap';
import { SamplerRack } from './SamplerRack';
import { editSample } from './samplerEdit';
import './sampler.css';

type EditorProps = { track: Track; close: () => void };
const analysisCache = new WeakMap<SampleSource, SampleAnalysis>();
function useAnalysis(s: SampleSource, p: SamplerPatch) {
  const [result, set] = useState<{ s: SampleSource; info: SampleAnalysis }>();
  const [error, fail] = useState('');
  const info = result?.s === s && result.info.start === p.start && result.info.end === p.end ? result.info : undefined;
  useEffect(() => {
    fail('');
    if (!s?.planes) return;
    const prev = analysisCache.get(s);
    if (prev?.start === p.start && prev.end === p.end) {
      set({ s, info: prev });
      return;
    }
    const job = new AbortController();
    const timeout = setTimeout(() => {
      const work = sampleJob(
        { kind: 'inspect', planes: s.planes, rate: s.rate, start: p.start, end: p.end },
        job.signal,
      );
      work
        .then((info) => {
          if (!job.signal.aborted) {
            analysisCache.set(s, info);
            set({ s, info });
          }
        })
        .catch((e) => {
          if (!job.signal.aborted) fail(e instanceof Error ? e.message : 'Could not analyze this sample.');
        });
    }, 110);
    return () => {
      clearTimeout(timeout);
      job.abort();
    };
  }, [s, p.start, p.end]);
  return { info, error };
}
function SessionPlay({ track }: { track: Track }) {
  const phase = useTransport((s) => s.phase);
  const active = phase === 'playing' || phase === 'preparing';
  const length = useConsole((s) => s.duration);
  return (
    <button
      onTouchStart={tapAfterDrag}
      className="utility-button sample-play"
      disabled={!length || !['idle', 'playing', 'preparing', 'paused'].includes(phase)}
      onClick={() => {
        if (active) {
          stopConsole();
          return;
        }
        if (track.midiDevices?.sequence?.enabled) seek(track.midiDevices.sequence.start);
        else if (transport().seconds >= length) seek(0);
        toggleConsole();
      }}
    >
      {active ? (
        <>
          <Square size={12} fill="currentColor" />
          Stop
        </>
      ) : (
        <>
          <Play size={13} fill="currentColor" />
          Play
        </>
      )}
    </button>
  );
}
function SampleEdit({ track, close }: EditorProps) {
  const { sampler: p, sample: s } = track.instrument;
  const { info, error } = useAnalysis(s, p);
  const [snap, setSnap] = useState(true);
  const tools = useSliceTools(track, info, snap);
  const [selected, choose] = useState(0);
  const preview = useRef<ReturnType<typeof setTimeout>>(undefined);
  const { curves } = track.mix;
  const motion = movesWindow(p, curves);
  const span = useTransport(
    useShallow((t) => (motion ? windowAt(p, s, curves, t.seconds, {} as SampleWindow) : p)),
  );
  const trigger = triggerKeys[useLaneReading(curves['sampler.trigger'], triggerKeys.indexOf(p.trigger))];
  const looping = loopKeys[useLaneReading(curves['sampler.loop'], loopKeys.indexOf(p.loop))];
  const reverse = !!useLaneReading(curves['sampler.reverse'], +p.reverse);
  const root = useLaneReading(curves['sampler.root'], p.root);
  const sliced = p.mode !== 'keys',
    loop = looping !== 'off' && trigger === 'gate';
  const index = Math.min(selected, p.slices.length - 1);
  const hit = usePerformance(
    (v) => v.held.find((h) => h.track === track.id && !h.key.startsWith('sampler:audition:'))?.event,
  );
  const id = 'sampler:audition:' + track.id;
  useEffect(
    () => () => {
      clearTimeout(preview.current);
      releaseKeys(id);
    },
    [id, s],
  );
  useEffect(() => {
    choose(0);
  }, [s]);
  useEffect(() => {
    if (hit && sliced) {
      const group =
        p.mode === 'zones' ? keyGroups(p).find((g) => g.low <= hit.pitch && hit.pitch <= g.high) : undefined;
      const pad = group
        ? p.layers === 'cycle'
          ? group.cuts.length === 1
            ? group.cuts[0]
            : -1
          : keyLayer(group, hit.velocity)
        : padIndex(p, hit.pitch);
      if (p.slices[pad]) choose(pad);
    }
  }, [hit, p.mode, p.mapping, p.base]);
  function select(i: number) {
    choose(i);
    performanceUpdate({ padPage: Math.floor(i / 16) });
  }
  function audition(i: number) {
    clearTimeout(preview.current);
    noteOff(id);
    noteOn(
      id,
      sliced ? padPitch(p, i) : root,
      performanceState().velocity,
      track.id,
      'local',
      undefined,
      p.mode === 'zones' ? i : undefined,
    );
    preview.current = setTimeout(() => noteOff(id), 550);
  }
  const tuning = info?.hz ? 69 + 12 * Math.log2(info.hz / 440) : undefined;
  const detected = tuning !== undefined ? clamp(Math.round(tuning), 0, 127) : undefined;
  function seconds(label: string, k: 'start' | 'end' | 'loopIn' | 'loopOut', lower: number, upper: number) {
    return (
      <Numeric
        label={label + ' (s)'}
        lane={sliced ? undefined : 'sampler.' + k}
        automated={!sliced && !!curves['sampler.' + k]?.length}
        value={span[k] / s.rate}
        step={1 / s.rate}
        min={lower / s.rate}
        max={upper / s.rate}
        update={(v) => {
          const frame = clamp(Math.round(s.rate * v), lower, upper);
          const patch =
            k === 'start'
              ? sampleRange(p, frame, p.end)
              : k === 'end'
                ? sampleRange(p, p.start, frame)
                : { [k]: frame };
          editSample(track, patch, k);
        }}
      />
    );
  }
  return (
    <>
      <div className="sample-modes">
        <div className="sample-switch" role="group" aria-label="Sampler mode">
          {Object.entries(modes).map(([k, label]) => (
            <button
              onTouchStart={tapAfterDrag}
              key={k}
              aria-pressed={k === p.mode}
              onClick={() => {
                if (k === p.mode) return;
                editSample(track, { mode: k as SamplerPatch['mode'], trigger: k === 'slices' ? 'once' : 'gate' });
                select(0);
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <label data-lane-key="sampler.trigger">
          Trigger
          <select
            value={trigger}
            disabled={!!curves['sampler.trigger']?.length}
            onChange={(e) => editSample(track, { trigger: e.target.value as SamplerPatch['trigger'] })}
          >
            {Object.entries(triggers)
              .filter(([k]) => p.mode === 'slices' || trigger === 'through' || k !== 'through')
              .map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
          </select>
        </label>
        {(trigger === 'gate' || !!curves['sampler.trigger']?.length) && (
          <Choice
            lane="sampler.loop"
            automated={!!curves['sampler.loop']?.length}
            label="Loop"
            value={looping}
            options={loops}
            update={(loop) => editSample(track, { loop })}
          />
        )}
        <button
          onTouchStart={tapAfterDrag}
          className="utility-button"
          data-lane-key="sampler.reverse"
          disabled={!!curves['sampler.reverse']?.length}
          aria-pressed={reverse}
          onClick={() => editSample(track, { reverse: !p.reverse })}
        >
          Reverse
        </button>
        <button onTouchStart={tapAfterDrag} className="utility-button" onClick={() => audition(index)}>
          <Play size={13} />
          Audition
        </button>
        <button
          className="utility-button"
          type="button"
          title="Silence live keys and auditions. Keep playing the arrangement."
          aria-label="Silence keys"
          onTouchStart={tapAfterDrag}
          onClick={() => {
            clearTimeout(preview.current);
            silenceKeys(track.id);
          }}
        >
          <Square size={12} fill="currentColor" />
          Silence keys
        </button>
        <SessionPlay track={track} />
      </div>
      <div className="sample-display">
        <SampleMap
          key={s.id}
          track={track}
          index={index}
          select={select}
          audition={audition}
          snap={snap}
          setSnap={setSnap}
          proposed={tools.preview}
          span={span}
          looping={!sliced && loop}
          reverse={reverse}
        />
        {error && <p role="alert">{error}</p>}
        <div className="sample-fields sample-range">
          {seconds('Start', 'start', 0, p.end - 1)}
          {seconds('End', 'end', p.start + 1, s.frames)}
          {!sliced && loop && (
            <>
              {seconds('Loop in', 'loopIn', p.start, p.loopOut - 1)}
              {seconds('Loop out', 'loopOut', p.loopIn + 1, p.end)}
            </>
          )}
          {!sliced && (
            <>
              <label data-lane-key="sampler.root">
                Root key
                <select
                  disabled={!!curves['sampler.root']?.length}
                  value={root}
                  onChange={(e) => editSample(track, { root: +e.target.value })}
                >
                  {Array.from({ length: 128 }, (_, i) => (
                    <option key={i} value={i}>
                      {noteName(i)}
                    </option>
                  ))}
                </select>
              </label>
              <button
                onTouchStart={tapAfterDrag}
                disabled={
                  detected === undefined || !!curves['sampler.root']?.length || !!curves['sampler.fine']?.length
                }
                className="utility-button"
                title={info?.hz ? info.hz.toFixed(2) + ' Hz · Tune to the nearest note' : 'No stable pitch'}
                onClick={() =>
                  editSample(
                    track,
                    { root: detected, fine: clamp(Math.round((detected - tuning) * 100), -100, 100) },
                    undefined,
                    'Set detected root',
                  )
                }
              >
                {detected !== undefined
                  ? 'Tune to ' + noteName(detected)
                  : info || error
                    ? 'No clear pitch'
                    : 'Analyzing…'}
              </button>
            </>
          )}
          <button
            onTouchStart={tapAfterDrag}
            className="utility-button"
            disabled={!info?.peak}
            title="Set sample gain so the source peaks at −1 dBFS before modulation and filtering"
            onClick={() =>
              editSample(
                track,
                { gain: clamp(Math.round((-1 - 20 * Math.log10(info.peak)) * 10) / 10, -60, 18) },
                undefined,
                'Set sample level',
              )
            }
          >
            Normalize
          </button>
        </div>
      </div>
      {sliced && (
        <SamplerSlices track={track} info={info} index={index} tools={tools} select={select} audition={audition} />
      )}
      <SamplerRack track={track} close={close} />
    </>
  );
}

export default function SamplerEditor({ track, close }: EditorProps) {
  useComputerKeys(track, true);
  return (
    <Dialog
      trackId={track.id}
      title="Sampler"
      icon={<AudioLines size={20} />}
      className="midi-voice sampler"
      close={close}
      footer={
        <>
          <MidiMessage />
          <MidiKeyboard track={track} modal />
        </>
      }
    >
      <SamplerSource track={track} />
      {track.instrument.sample?.planes ? (
        <SampleEdit track={track} close={close} />
      ) : (
        <p className="studio-note">Choose a sample source above to start playing.</p>
      )}
    </Dialog>
  );
}
