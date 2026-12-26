import { useSynthReadout } from './laneReadout';
import { useMidiReadout } from './midiReadout';
import { parts } from '../../lib/console/sparksTypes';
import { lazy, Suspense, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { AudioLines, Cable, ChevronRight, Dices, ListMusic, Network, Piano, Plus, Power, Rows3 } from 'lucide-react';
import {
  instrumentAutomation,
  instrumentPresets,
  newInstrument,
  type SynthParameter,
} from '../../lib/console/instrument';
import { editedSource, type Track } from '../../lib/console/model';
import { change, session, useConsole } from '../../lib/console/session';
import { recordingPhase, useTransport } from '../../lib/console/transport';
import { grids, midiDefault, performedNotes, type Clock } from '../../lib/console/midiDevices';
import { DeviceCard, DeviceControls, DeviceKnob } from './DeviceControls';
import { automate } from './desk';
import {
  chordTitles,
  changeProgression,
  newProgression,
  editDevice,
  insertDevice,
  newSeed,
  printLimit,
  printPerformance,
  titles,
  updateDevices,
  type Unit,
} from './midiDeviceEdit';
import { StepDisplay, PhraseDisplay, CurrentChord, LiveProgression } from './PatternDisplay';
import './midiDevices.css';

import { SamplerDevice } from './SamplerDevice';
const SamplerEditor = lazy(() => import('./SamplerEditor'));
const InstrumentEditor = lazy(() => import('./InstrumentEditor'));
const PatternEditor = lazy(() => import('./PatternEditor'));
const units = Object.keys(titles) as Unit[];
const presetGroups = [...new Set(instrumentPresets.map((p) => p.group))];
const icons = { sequence: Rows3, melody: Network, chords: ListMusic };

function SynthDevice({ track, open }: { key?: string; track: Track; open: () => void }) {
  const patch = useSynthReadout(track, true);
  const neutral = useMemo(() => newInstrument(patch.preset).patch, [patch.preset]);
  function knob(key: SynthParameter) {
    const { id, label, min, max, step, unit, log } = instrumentAutomation.find((p) => p.key === key);
    const curve = track.mix.curves[id];
    return (
      <DeviceKnob
        label={label}
        name={'Synthesizer ' + label}
        value={patch[key]}
        min={min}
        max={max}
        step={step}
        unit={unit}
        neutral={neutral[key]}
        log={log}
        lane={id}
        automated={!!curve?.length}
        automate={() => automate(track.id, id)}
        update={(v) => {
          const current = session().project.tracks.find((t) => t.id === track.id)?.instrument;
          if (current)
            change(
              track.id,
              { instrument: { ...current, patch: { ...current.patch, [key]: v } } },
              'Edit ' + label,
              'synth:' + track.id + key,
            );
        }}
      />
    );
  }
  return (
    <DeviceCard
      deviceId="synth"
      title="Synthesizer"
      icon={<AudioLines size={15} />}
      width={248}
      open={open}
      detailLabel={'Edit instrument · ' + track.name}
      className="midi-device"
    >
      <select
        className="pattern-select"
        aria-label="Synthesizer preset"
        value={patch.preset}
        onChange={(e) =>
          change(
            track.id,
            { instrument: { ...track.instrument, patch: newInstrument(e.currentTarget.value).patch } },
            'Change synthesizer preset',
          )
        }
      >
        {presetGroups.map((g) => (
          <optgroup key={g} label={g}>
            {instrumentPresets
              .filter((p) => p.group === g)
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
          </optgroup>
        ))}
      </select>
      <DeviceControls>
        {knob(patch.filter === 'off' ? 'balance' : 'cutoff')}
        {knob('attack')}
        {knob('release')}
      </DeviceControls>
      <div className="midi-device-extra">
        <DeviceControls>
          {knob('spread')}
          {knob('drive')}
          {knob('volume')}
        </DeviceControls>
      </div>
      <button className="pattern-link" onClick={open}>
        <Piano size={14} />
        Keys &amp; modulation
        <ChevronRight size={13} />
      </button>
    </DeviceCard>
  );
}

function SourceDevice({ track, open }: { key?: string; track: Track; open: (unit: Unit) => void }) {
  const d = track.midiDevices ?? midiDefault;
  const read = useMidiReadout(track, 'input');
  const n = useConsole((s) => performedNotes(track, s.project).length);
  const blocked = useTransport((s) => recordingPhase(s.phase) || s.midi);
  const limit = printLimit(track);
  const printIntro = 'Print the MIDI output to a new instrument and mute this source. Undo restores both.';
  return (
    <DeviceCard
      deviceId="midi"
      width={213}
      title="MIDI input"
      icon={<Cable size={15} />}
      className="midi-device midi-input"
    >
      <button
        className="source-select"
        aria-label="Play recorded MIDI"
        data-lane-key="midi.recorded"
        aria-pressed={read.value('recorded', d.recorded)}
        disabled={read.automated('recorded')}
        title="Play the piano roll alongside any enabled generators. Live keys remain available."
        onClick={() => updateDevices(track, { recorded: !d.recorded }, 'Toggle recorded MIDI')}
      >
        <Power size={13} />
        <span>Recorded notes</span>
        <b>{track.instrument.notes.length}</b>
      </button>
      {units.map((unit) => {
        const existing = d[unit],
          Icon = icons[unit];
        const name = titles[unit];
        return (
          <button
            key={unit}
            className="source-select"
            data-lane-key={existing ? 'midi.' + unit + '.enabled' : undefined}
            data-on={!!existing?.enabled}
            aria-label={(existing ? 'Edit ' : 'Add ') + name}
            onClick={() => (existing ? open(unit) : insertDevice(track, unit))}
          >
            <Icon size={14} />
            <span>{name}</span>
            {existing ? <ChevronRight size={14} /> : <Plus size={14} />}
          </button>
        );
      })}
      <button
        className="pattern-link"
        disabled={!!limit || blocked}
        title={limit || printIntro}
        onClick={() => printPerformance(track)}
        aria-label="Print MIDI to new track"
      >
        Print {n || ''} {n === 1 ? 'note' : 'notes'} to new track
        <ChevronRight size={13} />
      </button>
    </DeviceCard>
  );
}

function UnitCard({ unit, track, open }: { key?: string; unit: Unit; track: Track; open: () => void }) {
  const d = track.midiDevices,
    value = d[unit],
    Icon = icons[unit];
  const read = useMidiReadout(track, unit);
  const progression = useMidiReadout(track, 'progression');
  const seq = d.sequence,
    m = d.melody,
    ch = d.chords;
  function control(clock: Clock, k: 'gate' | 'swing' | 'transpose' | 'repeats') {
    const [label, min, max, unitLabel, neutral] = (
      {
        gate: ['Gate', 5, 150, '%', 85],
        swing: ['Swing', 0, 75, '%', 0],
        transpose: ['Pitch', -36, 36, 'st', 0],
        repeats: ['Repeats', 1, 32, '×', 2],
      } as const
    )[k];
    return (
      <DeviceKnob
        label={label}
        name={titles[unit] + ' ' + label}
        min={min}
        max={max}
        {...(k === 'repeats' ? { value: clock[k] } : read.field(k, clock[k]))}
        unit={unitLabel}
        neutral={neutral}
        disabled={k === 'swing' && clock.division % 2 !== 0}
        update={(v) => editDevice(track, unit, { [k]: v }, k)}
      />
    );
  }
  return (
    <DeviceCard
      title={titles[unit]}
      icon={<Icon size={15} />}
      deviceId={unit}
      powerLane={read.key('enabled')}
      enabled={read.value('enabled', value.enabled)}
      toggle={read.automated('enabled') ? undefined : () => editDevice(track, unit, { enabled: !value.enabled })}
      open={open}
      width={unit === 'sequence' ? 288 : 246}
      className="midi-device"
    >
      {unit === 'sequence' && (
        <>
          <StepDisplay s={seq} track={track} />
          <DeviceControls columns={4}>
            {control(seq, 'gate')}
            {control(seq, 'swing')}
            {control(seq, 'transpose')}
            {control(seq, 'repeats')}
          </DeviceControls>
          <button className="pattern-link" onClick={open}>
            {seq.count} steps · {grids[seq.division]} · Edit grid
            <ChevronRight size={13} />
          </button>
        </>
      )}
      {unit === 'melody' && (
        <>
          <button
            type="button"
            className="pattern-scope"
            onClick={open}
            aria-label={'View Sparks · ' + parts[m.part ?? 'melody']}
          >
            <PhraseDisplay track={track} />
            <span className="part-label">{parts[m.part ?? 'melody']}</span>
          </button>
          <DeviceControls>
            <DeviceKnob
              label="Variation"
              name="Sparks temperature"
              min={25}
              max={170}
              step={1}
              unit="%"
              {...read.field('temperature', m.temperature)}
              neutral={95}
              update={(v) => editDevice(track, 'melody', { temperature: v }, 'temperature', true)}
            />
            <DeviceKnob
              label="Density"
              name="Sparks density"
              min={1}
              max={5}
              {...read.field('density', m.density + 1)}
              neutral={3}
              update={(v) => editDevice(track, 'melody', { density: v - 1 }, 'density', true)}
            />
            {control(m, 'repeats')}
          </DeviceControls>
          <button
            className="pattern-link"
            data-lane-key={read.key('seed')}
            disabled={read.automated('seed')}
            onClick={() => editDevice(track, 'melody', { seed: newSeed() }, undefined, true)}
          >
            <Dices size={15} />
            Generate variation
          </button>
        </>
      )}
      {unit === 'chords' && ch.mode === 'progression' && (
        <>
          <button type="button" className="pattern-scope" onClick={open} aria-label="Edit chord progression">
            <LiveProgression track={track} />
          </button>
          <DeviceControls>
            <DeviceKnob
              label="Leading"
              name="Progression voice leading"
              {...progression.field('leading', ch.progression.leading)}
              min={0}
              max={100}
              unit="%"
              neutral={87}
              update={(leading) => changeProgression(track, { leading }, 'leading')}
            />
            <DeviceKnob
              label="Gate"
              name="Progression gate"
              {...progression.field('gate', ch.progression.gate)}
              min={5}
              max={150}
              unit="%"
              neutral={94}
              update={(gate) => changeProgression(track, { gate }, 'gate')}
            />
            <DeviceKnob
              label="Velocity"
              name="Progression velocity"
              {...progression.field('velocity', ch.progression.velocity)}
              min={1}
              max={127}
              neutral={88}
              update={(velocity) => changeProgression(track, { velocity }, 'velocity')}
            />
          </DeviceControls>
          <button
            className="pattern-link"
            data-lane-key={progression.key('seed')}
            disabled={progression.automated('seed') || ch.progression.locks.length === ch.progression.degrees.length}
            onClick={() => newProgression(track)}
          >
            <Dices size={15} />
            Generate progression
          </button>
        </>
      )}
      {unit === 'chords' && ch.mode !== 'progression' && (
        <>
          <button type="button" className="pattern-scope" onClick={open} aria-label="View chord voicing">
            <CurrentChord track={track} />
          </button>
          <DeviceControls>
            <DeviceKnob
              label="Inversion"
              name="Chord inversion"
              min={-3}
              max={3}
              {...read.field('inversion', ch.inversion)}
              neutral={0}
              update={(v) => editDevice(track, 'chords', { inversion: v }, 'inversion')}
            />
            <DeviceKnob
              label="Spread"
              name="Chord spread"
              min={0}
              max={2}
              {...read.field('spread', ch.spread)}
              neutral={0}
              update={(v) => editDevice(track, 'chords', { spread: v }, 'spread')}
            />
            <DeviceKnob
              label="Voices"
              name="Chord voice velocity"
              min={1}
              max={125}
              unit="%"
              {...read.field('level', ch.level)}
              neutral={80}
              update={(v) => editDevice(track, 'chords', { level: v }, 'level')}
            />
          </DeviceControls>
          <select
            className="pattern-select"
            aria-label="Chord shape"
            data-lane-key={read.key('shape')}
            disabled={read.automated('shape')}
            value={read.value('shape', ch.shape)}
            onChange={(e) => editDevice(track, 'chords', { shape: e.target.value as typeof ch.shape })}
          >
            {Object.entries(chordTitles).map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </>
      )}
    </DeviceCard>
  );
}

export function MidiDevices({ track }: { track: Track }) {
  const [dialog, show] = useState<Unit | 'synth'>();
  const printed = useConsole((s) => !!editedSource(track, s.library));
  if (printed)
    return (
      <DeviceCard title="Editor audio" deviceId="printed" width={204}>
        <p className="studio-note">This channel plays the Editor render. Its MIDI chain is saved.</p>
        <button className="utility-button" onClick={() => change(track.id, { live: true }, 'Use live instrument')}>
          Use live MIDI
        </button>
      </DeviceCard>
    );
  return (
    <>
      <SourceDevice key="midi" track={track} open={show} />
      {units.map(
        (unit) =>
          track.midiDevices?.[unit] && <UnitCard unit={unit} key={unit} track={track} open={() => show(unit)} />,
      )}
      {track.instrument.sampler ? (
        <SamplerDevice track={track} open={() => show('synth')} />
      ) : (
        <SynthDevice key="synth" track={track} open={() => show('synth')} />
      )}
      {dialog &&
        createPortal(
          <Suspense fallback={null}>
            {dialog === 'synth' ? (
              track.instrument.sampler ? (
                <SamplerEditor track={track} close={() => show(undefined)} />
              ) : (
                <InstrumentEditor track={track} close={() => show(undefined)} />
              )
            ) : (
              track.midiDevices?.[dialog] && <PatternEditor unit={dialog} track={track} close={() => show(undefined)} />
            )}
          </Suspense>,
          document.body,
        )}
    </>
  );
}
