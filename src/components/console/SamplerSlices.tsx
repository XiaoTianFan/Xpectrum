import { ride, useRide } from './liveControls';
import { padControl } from '../../lib/console/samplerLanes';
import { useLaneReading, useSampleValues } from './laneReadout';
import { tapAfterDrag } from './Controls';
import { useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Play } from 'lucide-react';
import { cutDefaults, cutMethods, sampleCuts, type SampleAnalysis } from '../../lib/console/sampleAnalysis';
import { mappings, padPitch, sliceEnd, sliceAt, type Slice } from '../../lib/console/sampler';
import { noteName } from '../../lib/console/instrument';
import type { Track } from '../../lib/console/model';
import { useConsole } from '../../lib/console/session';
import { Numeric, Choice } from './PatternFields';
import { SamplerZones } from './SamplerZones';
import { SamplerPhrases } from './SamplerPhrases';
import { editSample } from './samplerEdit';
import { DeviceKnob } from './DeviceControls';

export function useSliceTools(track: Track, info: SampleAnalysis, snap: boolean) {
  const { sample: s, sampler: p } = track.instrument;
  const [o, change] = useState(cutDefaults);
  const [shown, set] = useState<{ mode: string; tab: string }>();
  const tab = shown?.mode === p.mode ? shown.tab : p.mode === 'zones' ? 'Key map' : 'Slice';
  const show = (tab: string) => set({ mode: p.mode, tab });
  const [pending, propose] = useState<Slice[]>();
  const bpm = useConsole((s) => s.project.bpm);
  const data = o.method === 'transients' || o.method === 'silence';
  const cuts = useMemo(
    () => (p.mode !== 'keys' ? sampleCuts(s, p, { ...o, snap }, bpm, info) : []),
    [info, o, s, snap, bpm, p.start, p.end, p.mode],
  );
  const preview =
    tab === 'Slice' && (p.slices.length === 1 || pending === p.slices) && (!data || info)
      ? cuts
          .slice(1)
          .filter((c) => !p.slices.some((s) => s.frame === c.frame))
          .map((c) => c.frame)
      : [];
  return {
    o,
    tab,
    show,
    bpm,
    data,
    cuts,
    preview,
    setup: (opts: typeof o) => {
      change(opts);
      propose(p.slices);
    },
  };
}

const padKeys = ['gain', 'pan', 'tune', 'length'] as const;
export function SamplerSlices({
  track,
  info,
  tools,
  index,
  select,
  audition,
}: {
  track: Track;
  info: SampleAnalysis;
  tools: ReturnType<typeof useSliceTools>;
  index: number;
  select: (i: number) => void;
  audition: (i: number) => void;
}) {
  const { sample: s, sampler: p } = track.instrument;
  const zone = p.slices[index];
  const writing = useRide(track.id);
  const { curves } = track.mix;
  const lane = (k: string) => padControl(index, k);
  const group = useLaneReading(curves[lane('group')], zone.group);
  const reversed = !!useLaneReading(curves[lane('reverse')], +zone.reverse);
  const shown = useSampleValues(curves, zone, padKeys, lane(''));
  const { o, setup, tab, show, bpm, data, cuts } = tools;
  function change(patch: Partial<Slice>, key?: string) {
    const keys = Object.keys(patch);
    if (keys.length === 1 && ride(track.id, { [lane(keys[0])]: Number(patch[keys[0]]) })) return;
    const slices = p.slices.slice();
    slices[index] = { ...zone, ...patch };
    editSample(track, { slices }, key ? 'slice-' + index + '-' + key : undefined);
  }
  function go(i: number) {
    select(i);
    audition(i);
  }
  function knob(key: 'tune' | 'gain' | 'pan' | 'length', label: string, min: number, max: number, unit: string) {
    return (
      <DeviceKnob
        label={label}
        name={'Slice ' + label}
        lane={lane(key)}
        automated={!writing && !!curves[lane(key)]?.length}
        value={shown[key]}
        min={min}
        max={max}
        step={key === 'tune' || key === 'gain' ? 0.1 : 1}
        unit={unit}
        neutral={sliceAt(0)[key]}
        update={(v) => change({ [key]: v }, key)}
      />
    );
  }
  return (
    <section className="sample-pads">
      <div className="sample-pad-title">
        <div className="sample-switch" role="group" aria-label="Slice tools">
          {(p.mode === 'zones'
            ? ['Slice', 'Key map', 'Sound', 'Make pattern']
            : ['Slice', 'Pad settings', 'Make pattern']
          ).map((name) => (
            <button onTouchStart={tapAfterDrag} key={name} aria-pressed={name === tab} onClick={() => show(name)}>
              {name}
            </button>
          ))}
        </div>
        <div className="sample-nav">
          <button
            onTouchStart={tapAfterDrag}
            aria-label="Previous slice"
            onClick={() => go((index - 1 + p.slices.length) % p.slices.length)}
          >
            <ChevronLeft size={15} />
          </button>
          <button onTouchStart={tapAfterDrag} aria-label="Audition slice" onClick={() => audition(index)}>
            <Play size={12} fill="currentColor" /> {index + 1}/{p.slices.length} · {noteName(padPitch(p, index))}
          </button>
          <button onTouchStart={tapAfterDrag} aria-label="Next slice" onClick={() => go((index + 1) % p.slices.length)}>
            <ChevronRight size={15} />
          </button>
        </div>
      </div>
      {p.slices[index]?.label && (
        <div className="sample-cut-label" title={p.slices[index].label}>
          {p.slices[index].label}
        </div>
      )}
      {tab === 'Slice' ? (
        <div className="sample-fields">
          <Choice label="Slice by" options={cutMethods} value={o.method} update={(method) => setup({ ...o, method })} />
          {o.method === 'transients' && (
            <label>
              Sensitivity · {o.sensitivity}%
              <input
                type="range"
                min={0}
                max={100}
                value={o.sensitivity}
                onChange={(e) => setup({ ...o, sensitivity: +e.target.value })}
              />
            </label>
          )}
          {o.method === 'silence' && (
            <Numeric
              label="Threshold dB"
              min={-84}
              max={-6}
              value={o.threshold}
              update={(threshold) => setup({ ...o, threshold })}
            />
          )}
          {data ? (
            <Numeric
              label={o.method === 'transients' ? 'Min gap (ms)' : 'Silence (ms)'}
              min={10}
              max={2000}
              value={o.gap}
              update={(gap) => setup({ ...o, gap })}
            />
          ) : o.method === 'equal' ? (
            <Numeric label="Parts" min={1} max={64} value={o.count} update={(count) => setup({ ...o, count })} />
          ) : (
            <label>
              Beats · {bpm} BPM
              <select value={o.beats} onChange={(e) => setup({ ...o, beats: +e.target.value })}>
                {[0.25, 0.5, 1, 2, 3, 4, 8, 16].map((n) => (
                  <option key={n}>{n}</option>
                ))}
              </select>
            </label>
          )}
          <button
            onTouchStart={tapAfterDrag}
            className="utility-button primary"
            disabled={(data && !info) || cuts.length < 2}
            onClick={() => {
              editSample(track, { slices: cuts }, undefined, 'Slice sample');
              if (p.mode === 'zones') show('Key map');
              select(0);
            }}
          >
            {data && !info ? 'Analyzing…' : cuts.length === 1 ? 'No cuts found' : 'Create ' + cuts.length + ' slices'}
          </button>
          <button
            onTouchStart={tapAfterDrag}
            className="utility-button"
            disabled={p.slices.length === 1}
            onClick={() => {
              editSample(track, { slices: [sliceAt(p.start)] }, undefined, 'Remove slice markers');
              select(0);
            }}
          >
            Clear slices
          </button>
          {p.mode === 'slices' && (
            <Choice
              label="Pad layout"
              options={mappings}
              value={p.mapping}
              update={(mapping) => editSample(track, { mapping })}
            />
          )}
          {p.mode === 'slices' && p.mapping === 'keys' && (
            <label>
              First key
              <select value={p.base} onChange={(e) => editSample(track, { base: +e.target.value })}>
                {Array.from({ length: 65 }, (_, i) => (
                  <option key={i} value={i}>
                    {noteName(i)}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      ) : tab === 'Key map' ? (
        <SamplerZones track={track} index={index} pick={go} change={change} />
      ) : tab === 'Pad settings' || tab === 'Sound' ? (
        <div className="sample-pad-settings">
          {knob('gain', 'Gain', -60, 18, 'dB')}
          {knob('tune', 'Tune', -24, 24, 'st')}
          {knob('pan', 'Pan', -100, 100, '%')}
          {knob('length', 'Length', 1, 100, '%')}
          <div className="sample-fields">
            <Numeric
              label="At (s)"
              min={(p.slices[index - 1]?.frame + 1 || 0) / s.rate}
              max={(sliceEnd(p, index) - 1) / s.rate}
              step={1 / s.rate}
              value={zone.frame / s.rate}
              update={(v) => {
                const frame = Math.round(s.rate * v);
                if (index) change({ frame }, 'position');
                else
                  editSample(
                    track,
                    {
                      start: frame,
                      slices: [{ ...zone, frame }, ...p.slices.slice(1)],
                      loopIn: Math.max(frame, p.loopIn),
                      loopOut: Math.max(frame + 1, p.loopOut),
                    },
                    'padStart',
                  );
              }}
            />
            <label data-lane-key={lane('group')}>
              Choke group
              <select
                value={group}
                disabled={!writing && !!curves[lane('group')]?.length}
                onChange={(e) => change({ group: +e.target.value })}
              >
                {Array.from({ length: 9 }, (_, i) => (
                  <option key={i} value={i}>
                    {i || 'Off'}
                  </option>
                ))}
              </select>
            </label>
            <button
              onTouchStart={tapAfterDrag}
              className="utility-button"
              data-lane-key={lane('reverse')}
              aria-pressed={reversed}
              disabled={!writing && !!curves[lane('reverse')]?.length}
              onClick={() => change({ reverse: !reversed })}
            >
              Reverse pad
            </button>
            <button onTouchStart={tapAfterDrag} className="utility-button" onClick={() => change(sliceAt(zone.frame))}>
              Reset pad
            </button>
          </div>
        </div>
      ) : (
        <SamplerPhrases track={track} />
      )}
    </section>
  );
}
