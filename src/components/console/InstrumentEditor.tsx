import { useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowRight, ChevronLeft, ChevronRight, Piano, RotateCcw, Spline } from 'lucide-react';
import { touchRange } from './Controls';
import { Dialog, NumericEntry, tapAfterDrag } from './Controls';
import { DeviceKnob, DeviceControls } from './DeviceControls';
import { change, finishChange, session } from '../../lib/console/session';
import { valueAt, type Track } from '../../lib/console/model';
import { useTransport } from '../../lib/console/transport';
import {
  instrumentPresets as presets,
  instrumentAutomation,
  instrumentDiscreteAutomation,
  newInstrument,
  noteName,
  percussionName,
  modSlots,
  type SynthParameter,
  type SynthSwitch,
  type SynthPatch,
} from '../../lib/console/instrument';
import { usePerformance } from '../../lib/console/midiPerformance';
import { parameterReset } from '../parameterReset';
import { automate } from './desk';
import { MidiKeyboard, MidiMessage, useComputerKeys } from './MidiKeyboard';
import { BodyPlot, EnvelopePlot, FilterPlot, MotionPlot, OutputPlot, WaveStrip } from './SynthPlots';
import { SynthWheels } from './SynthWheels';
import './synth.css';

const banks = [...new Set(presets.map((p) => p.group))].map((group) => ({
  group,
  items: presets.filter((p) => p.group === group),
}));
const numberControls = Object.fromEntries(instrumentAutomation.map((p) => [p.key, p])) as Record<
  SynthParameter,
  (typeof instrumentAutomation)[number]
>;
const selectors = Object.fromEntries(instrumentDiscreteAutomation.map((p) => [p.key, p])) as Record<
  SynthSwitch,
  (typeof instrumentDiscreteAutomation)[number]
>;
const polyphony = Array.from({ length: selectors.polyphony.max }, (_, i) => String(i + 1));
const names: Record<string, string> = {
  saw: 'Saw',
  lowpass: 'Low pass',
  highpass: 'High pass',
  bandpass: 'Band pass',
  off: 'Off',
  lfo1: 'LFO 1',
  lfo2: 'LFO 2',
  aux: 'Mod env',
  amp: 'Amp env',
  fm: 'FM depth',
  level: 'Volume',
  key: 'Key tracking',
  wheel: 'Mod wheel',
  balance: 'A / B mix',
  body: 'Body mix',
  unison: 'Unison',
  morph: 'A morph',
  skin: 'Membrane',
  strike: 'Strike position',
  hammer: 'Hammered string',
  pluck: 'Plucked string',
  bow: 'Bowed string',
  rise: 'Ramp up',
  fall: 'Ramp down',
  random: 'Random',
  smooth: 'Soft random',
};
const groups = ['Oscillators', 'Resonator', 'Filter', 'Voice', 'Envelopes', 'Motion', 'Modulation matrix'] as const;
type SectionName = (typeof groups)[number];

function Section({ title, aside, children }: { title: SectionName; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="synth-panel" aria-label={title} data-section={groups.indexOf(title)}>
      <h3>
        {title}
        {aside && <span>{aside}</span>}
      </h3>
      {children}
    </section>
  );
}

// Locked controls show the effective value of the lane. Updating a
// running transport is throttled independently of worklet automation.
function usePatch(track: Track) {
  const { patch } = track.instrument,
    curves = track.mix.curves;
  const active = useMemo(() => Object.keys(curves).some((k) => k.startsWith('synth.') && curves[k]?.length), [curves]);
  const t = useTransport((s) => (active ? (s.phase === 'playing' ? Math.floor(s.seconds * 12) / 12 : s.seconds) : 0));
  return useMemo(() => {
    if (!active) return patch;
    const out = { ...patch };
    for (const item of instrumentAutomation) {
      const points = curves[item.id];
      if (points?.length) out[item.key] = valueAt(points, t, patch[item.key]);
    }
    for (const item of instrumentDiscreteAutomation) {
      const points = curves[item.id];
      if (!points?.length) continue;
      let start = 0,
        end = points.length;
      while (end - start > 1) {
        const mid = (end + start) >>> 1;
        if (points[mid].time <= t) start = mid;
        else end = mid;
      }
      const index = Math.round(points[start].value);
      Object.assign(out, { [item.key]: item.choices ? item.choices[index] : index });
    }
    return out;
  }, [patch, curves, active, t]);
}

function RouteButton({ label, active, onClick }: { label: string; active: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      className="synth-route"
      data-automated={active}
      onTouchStart={tapAfterDrag}
      aria-label={'Automate ' + label}
      title={(active ? 'Edit ' : 'Draw ') + label + ' automation'}
      onClick={onClick}
    >
      <Spline size={13} />
    </button>
  );
}

type RailProps = {
  key?: string;
  control: SynthParameter;
  label?: string;
  value: number;
  neutral: number;
  locked: boolean;
  update: (value: number) => void;
  lane: () => void;
};
function Rail({ control, label, value, neutral, locked, update, lane }: RailProps) {
  const { min, max, step, unit, log, label: name } = numberControls[control];
  const precision = step >= 1 ? 0 : 1;
  const fraction = log ? Math.log(value / min) / Math.log(max / min) : (value - min) / (max - min);
  const origin = min < 0 ? 50 : 0;
  const pct = fraction * 100;
  const fill =
    'linear-gradient(to right,#d6d3cd ' +
    Math.min(origin, pct) +
    '%,var(--synth-accent) ' +
    Math.min(origin, pct) +
    '% ' +
    Math.max(origin, pct) +
    '%,#d6d3cd ' +
    Math.max(origin, pct) +
    '%)';
  function set(v: number) {
    update(log ? Math.round((min * (max / min) ** (v / 10000)) / step) * step : v);
  }
  function reset() {
    update(neutral);
    finishChange();
  }
  return (
    <div className="synth-rail" data-lane-key={'synth.' + control}>
      {label && <span title={name}>{label}</span>}
      <input
        aria-label={name}
        type="range"
        min={log ? 0 : min}
        max={log ? 10000 : max}
        step={log ? 1 : step}
        value={log ? Math.round(10000 * fraction) : value}
        aria-valuetext={Number(value.toFixed(precision)) + unit}
        disabled={locked}
        style={{ backgroundImage: fill }}
        {...parameterReset(reset, locked)}
        onPointerDown={(e) => touchRange(e, set)}
        onChange={(e) => set(e.currentTarget.valueAsNumber)}
        onKeyDown={(e) => {
          if (!log) return;
          const dir =
            e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : 0;
          if (!dir) return;
          e.preventDefault();
          update(Math.max(min, Math.min(max, value + dir * step)));
        }}
        onPointerUp={finishChange}
        onPointerCancel={finishChange}
        onKeyUp={finishChange}
        onBlur={finishChange}
      />
      <div className="synth-rail-value" title={name}>
        <NumericEntry
          label={name + ' value'}
          value={value}
          precision={precision}
          step={step}
          min={min}
          max={max}
          neutral={neutral}
          disabled={locked}
          update={(v) => update(Number((Math.round(v / step) * step).toFixed(precision)))}
        />
        <span>{unit}</span>
      </div>
      <RouteButton label={name} active={locked} onClick={lane} />
    </div>
  );
}

export default function InstrumentEditor({ track, close }: { track: Track; close: () => void }) {
  useComputerKeys(track, true);
  const grid = useRef<HTMLDivElement>(null);
  const [shortcuts, showShortcuts] = useState(true);
  const p = usePatch(track);
  const hold = usePerformance((s) => s.held.find((h) => h.track === track.id));
  const key = hold?.voices?.[0] ?? hold?.event;
  const velocity = usePerformance((s) => key?.velocity ?? s.velocity);
  const pitch = key?.pitch ?? (p.kit === 'off' ? 60 : 36);
  const played = { patch: p, pitch, velocity };
  const index = presets.findIndex((preset) => preset.id === p.preset);
  const factory = (presets[index] ?? presets[0]).patch;
  const modified = Object.keys(factory).some((k) => factory[k] !== track.instrument.patch[k]);
  const locked = (k: SynthParameter | SynthSwitch) => !!track.mix.curves['synth.' + k]?.length;
  const automated = Object.keys(track.mix.curves).filter(
    (k) => k.startsWith('synth.') && track.mix.curves[k]?.length,
  ).length;
  function update(edit: Partial<SynthPatch>, gesture?: string) {
    // A captured pointer can outlive a rerender or a MIDI note edit.
    const instrument = session().project.tracks.find((t) => t.id === track.id)?.instrument;
    if (!instrument || Object.keys(edit).every((k) => instrument.patch[k] === edit[k])) return;
    change(
      track.id,
      { instrument: { ...instrument, patch: { ...instrument.patch, ...edit } } },
      'Edit synthesizer',
      gesture ? 'synth:' + track.id + ':' + gesture : undefined,
    );
  }
  function next(direction: number) {
    update(presets[(index + direction + presets.length) % presets.length].patch);
  }
  function lane(k: SynthSwitch | SynthParameter) {
    finishChange();
    close();
    automate(track.id, 'synth.' + k);
  }
  function choose(k: SynthSwitch, label?: string) {
    const { label: name, choices } = selectors[k];
    const active = locked(k);
    return (
      <div className="synth-choice" data-lane-key={'synth.' + k}>
        {label && <span title={name}>{label}</span>}
        <select
          aria-label={name}
          disabled={active}
          value={p[k]}
          {...parameterReset(() => update({ [k]: factory[k] }), active)}
          onChange={(e) => update({ [k]: k === 'polyphony' ? Number(e.target.value) : e.target.value })}
        >
          {(choices ?? polyphony).map((value) => (
            <option key={value} value={value}>
              {names[value] ?? value[0].toUpperCase() + value.slice(1)}
            </option>
          ))}
        </select>
        <RouteButton label={name} active={active} onClick={() => lane(k)} />
      </div>
    );
  }
  function knob(k: SynthParameter, label?: string, disabled = false) {
    const { min, max, step, unit, label: name, log } = numberControls[k];
    const continuous = k === 'noiseDecay' || k === 'fmDecay';
    return (
      <DeviceKnob
        key={k}
        name={name}
        label={label ?? name}
        min={min}
        max={max}
        step={step}
        unit={unit}
        value={p[k]}
        neutral={factory[k]}
        log={log || continuous || k === 'lfoFade'}
        disabled={disabled}
        display={continuous && !p[k] ? (k === 'noiseDecay' && p.kit !== 'off' ? 'Kit' : 'Hold') : undefined}
        lane={'synth.' + k}
        automated={locked(k)}
        automate={() => lane(k)}
        update={(v) => update({ [k]: v }, k)}
      />
    );
  }
  function rail(k: SynthParameter, label?: string) {
    return (
      <Rail
        key={k}
        control={k}
        label={label}
        value={p[k]}
        neutral={factory[k]}
        locked={locked(k)}
        update={(v) => update({ [k]: v }, k)}
        lane={() => lane(k)}
      />
    );
  }
  function wave(k: 'a' | 'b' | 'frameWave', label: string) {
    const morph = k === 'frameWave';
    return (
      <div className="synth-wave">
        {choose(k, label)}
        <WaveStrip shape={morph ? p.a : p[k]} target={morph ? p[k] : undefined} mix={morph ? p.morph * 0.01 : 0} />
      </div>
    );
  }
  function envelope(aux: boolean) {
    const keys = aux
      ? (['auxAttack', 'auxDecay', 'auxSustain', 'auxRelease'] as const)
      : (['attack', 'decay', 'sustain', 'release'] as const);
    return (
      <div className="synth-env">
        <div>
          <span>{aux ? 'Mod' : 'Amp'}</span>
          <EnvelopePlot attack={p[keys[0]]} decay={p[keys[1]]} sustain={p[keys[2]]} release={p[keys[3]]} />
        </div>
        <div>{keys.map((k, i) => rail(k, 'ADSR'[i]))}</div>
      </div>
    );
  }
  function modulator(first: boolean) {
    const shape = first ? 'motionA' : 'motionB',
      rate = first ? 'rate' : 'lfo2Rate';
    return (
      <div className="synth-lfo">
        <div>
          {choose(shape, first ? 'LFO 1' : 'LFO 2')}
          <MotionPlot shape={p[shape]} rate={p[rate]} fade={first ? p.lfoFade : 0} />
        </div>
        {knob(rate, 'Rate')}
      </div>
    );
  }
  const off = p.filter === 'off';
  return (
    <Dialog
      trackId={track.id}
      title={'Synthesizer · ' + track.name}
      icon={<Piano size={20} />}
      close={close}
      className="midi-voice synth"
      footer={
        <div>
          <MidiMessage />
          <MidiKeyboard track={track} modal wheels={<SynthWheels key={track.id} />} />
        </div>
      }
    >
      <div className="synth-bank">
        <button className="midi-ops" onTouchStart={tapAfterDrag} onClick={() => next(-1)} aria-label="Previous preset">
          <ChevronLeft size={16} />
        </button>
        <select
          aria-label="Instrument preset"
          value={p.preset}
          onChange={(e) => update(newInstrument(e.target.value).patch)}
        >
          {banks.map(({ group, items }) => (
            <optgroup key={group} label={group}>
              {items.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
        <button className="midi-ops" onTouchStart={tapAfterDrag} onClick={() => next(1)} aria-label="Next preset">
          <ChevronRight size={16} />
        </button>
        <button
          className="midi-ops"
          onTouchStart={tapAfterDrag}
          title="Restore factory preset"
          aria-label="Reset preset"
          disabled={!modified}
          onClick={() => update(factory)}
        >
          <RotateCcw size={14} />
          <span>Reset</span>
        </button>
        <span className="synth-bank-label">
          {presets[index]?.group}
          {modified ? ' · Edited' : ''}
        </span>
        <button
          type="button"
          className="synth-hint"
          onTouchStart={tapAfterDrag}
          aria-label="Show automation shortcuts"
          aria-pressed={shortcuts}
          title={
            automated
              ? 'Automated values follow the playhead. Toggle other automation shortcuts.'
              : 'Toggle automation shortcuts beside each control'
          }
          onClick={() => showShortcuts((v) => !v)}
        >
          <Spline size={14} />
          Automation{automated ? ' · ' + automated : ''}
        </button>
        <select
          aria-label="Jump to synth section"
          value=""
          onChange={(e) => {
            const target = grid.current.children[Number(e.target.value)];
            target?.scrollIntoView({ block: 'start' });
          }}
        >
          <option value="" disabled>
            Go to
          </option>
          {groups.map((item, i) => (
            <option key={item} value={i}>
              {item}
            </option>
          ))}
        </select>
      </div>

      <div className="synth-grid" ref={grid} data-shortcuts={shortcuts}>
        <Section title="Oscillators" aside="A → Morph">
          <div className="synth-visual">
            {wave('a', 'A')}
            {wave('b', 'B')}
            {wave('frameWave', 'Morph')}
          </div>
          <DeviceControls columns={4}>
            {knob('balance', 'A / B mix')}
            {knob('morph', 'A morph')}
            {knob('interval', 'B interval')}
            {knob('detune', 'B fine')}
            {knob('unison', 'Unison')}
            {knob('unisonTune', 'Detune')}
            {knob('sub', 'Sub')}
            {knob('ring', 'Ring')}
          </DeviceControls>
        </Section>

        <Section title="Resonator" aside="8 modes">
          <div className="synth-visual">
            {choose('bodyModel', 'Material')}
            <BodyPlot {...played} />
          </div>
          <DeviceControls columns={4}>
            {knob('body', 'Body')}
            {knob('strike', 'Strike')}
            {knob('stiffness', 'Stiffness')}
            {knob('damping', 'Damping')}
            {knob('bodyTime', 'Ring time')}
            {knob('noise')}
            {knob('noiseDecay', 'Decay')}
            {knob('noiseColor', 'Color')}
          </DeviceControls>
        </Section>

        <Section
          title="Filter"
          aside={!off && !locked('cutoff') && !locked('resonance') ? 'Drag cutoff + Q' : undefined}
        >
          <div className="synth-visual">
            {choose('filter', 'Type')}
            <FilterPlot
              {...played}
              locked={locked('cutoff') || locked('resonance')}
              update={(cutoff, resonance) => update({ cutoff, resonance }, 'filterXY')}
            />
          </div>
          <DeviceControls columns={4}>
            {knob('cutoff', undefined, off)}
            {knob('resonance', 'Q', off)}
            {knob('filterAmount', 'Env', off)}
            {knob('drive', 'Drive')}
            {knob('tracking', 'Key track', off)}
            {knob('velocityTone', 'Velocity', off)}
            {knob('sweep', 'Pitch env')}
            {knob('sweepTime', 'Decay')}
          </DeviceControls>
        </Section>

        <Section title="Voice" aside={(p.kit === 'off' ? noteName(pitch) : percussionName(pitch)) + ' · ' + velocity}>
          <div className="synth-visual">
            <div className="synth-map">
              {choose('kit', 'Kit')}
              {choose('polyphony', 'Poly')}
            </div>
            <OutputPlot {...played} />
          </div>
          <DeviceControls columns={4}>
            {knob('volume')}
            {knob('pitch')}
            {knob('spread', 'Width')}
            {knob('sensitivity', 'Velocity')}
            {knob('fm')}
            {knob('ratio')}
            {knob('fmDecay')}
            {knob('drift', 'Drift')}
          </DeviceControls>
        </Section>

        <Section title="Envelopes" aside="ADSR">
          {envelope(false)}
          {envelope(true)}
        </Section>
        <Section title="Motion" aside="LFO 1 + 2">
          {modulator(true)}
          {modulator(false)}
          <DeviceControls columns={4}>
            {knob('vibrato')}
            {knob('tremolo')}
            {knob('lfoFade', 'Fade-in')}
            {knob('wheelVibrato', 'Wheel vib')}
          </DeviceControls>
        </Section>

        <Section title="Modulation matrix" aside={modSlots.filter((i) => p['depth' + i]).length + ' / 4 active'}>
          <div className="synth-matrix">
            <div className="synth-matrix-row">
              <span />
              <span>Source</span>
              <span />
              <span>Destination</span>
              <span>Depth</span>
            </div>
            {modSlots.map((i) => {
              const source = ('source' + i) as SynthSwitch,
                dest = ('dest' + i) as SynthSwitch,
                depth = ('depth' + i) as SynthParameter;
              return (
                <div key={i} className="synth-matrix-row" data-active={!!p[depth]}>
                  <b>{i}</b>
                  {choose(source)}
                  <ArrowRight size={13} />
                  {choose(dest)}
                  {rail(depth)}
                </div>
              );
            })}
            <p>Negative depth reverses the modulation. Set depth to zero to bypass a route.</p>
          </div>
        </Section>
      </div>
    </Dialog>
  );
}
