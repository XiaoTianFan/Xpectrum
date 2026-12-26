import { useMidiReadout } from './midiReadout';
import { tapAfterDrag } from './Controls';
import { useState } from 'react';
import { LockKeyhole, LockKeyholeOpen, Dices } from 'lucide-react';
import { noteName } from '../../lib/console/instrument';
import { maxTime, type Track } from '../../lib/console/model';
import { chordInfo, traditions, endings, colours, patterns, type Progression } from '../../lib/console/progression';
import { changeProgression, editDevice, newProgression, scaleTitles } from './midiDeviceEdit';
import { Choice, names, Numeric } from './PatternFields';
import { DeviceKnob, DeviceControls } from './DeviceControls';
import { ProgressionDisplay, useProgressionDisplay } from './PatternDisplay';
import { useComputerKeys, MidiKeyboard } from './MidiKeyboard';

export function ProgressionEditor({ track }: { track: Track }) {
  const c = track.midiDevices.chords,
    p = c.progression;
  const read = useMidiReadout(track, 'progression'),
    ch = useMidiReadout(track, 'chords');
  const [cursor, set] = useState(0);
  const i = Math.min(p.degrees.length - 1, cursor);
  const { active, rows } = useProgressionDisplay(track);
  const locked = p.locks.includes(i);
  const arp = ['rise', 'fall', 'broken'].includes(p.rhythm);
  const change = (patch: Partial<Progression>, key?: string, count?: number) =>
    changeProgression(track, patch, key, count);
  const note = rows[i];
  const mark = (n: number, on: boolean) => (on ? [...new Set([...p.locks, n])] : p.locks.filter((j) => j !== n));
  const canGenerate = p.degrees.some(
    (_, index) =>
      !p.locks.includes(index) &&
      (p.ending === 'free' ||
        (index > 0 && index < p.degrees.length - (p.ending === 'home' ? 2 : p.ending === 'half' ? 1 : 0))),
  );
  useComputerKeys(track, true);
  return (
    <>
      <div className="pattern-fields">
        <label data-lane-key={ch.key('key')}>
          Key
          <select
            disabled={ch.automated('key')}
            value={ch.value('key', c.key)}
            onChange={(e) => editDevice(track, 'chords', { key: +e.target.value })}
          >
            {names.map((v, i) => (
              <option key={i} value={i}>
                {v}
              </option>
            ))}
          </select>
        </label>
        <Choice
          label="Scale"
          options={scaleTitles}
          {...ch.field('scale', c.scale)}
          update={(scale) => changeProgression(track, {}, undefined, undefined, scale)}
        />
        <Choice
          label="Style"
          options={traditions}
          {...read.field('style', p.style)}
          update={(style) => change({ style })}
        />
        <Choice
          label="Ending"
          options={endings}
          {...read.field('ending', p.ending)}
          update={(ending) => change({ ending })}
        />
        <Numeric
          label="Chords"
          min={2}
          max={16}
          value={p.degrees.length}
          update={(count) => change({}, 'length', count)}
        />
      </div>
      <div className="chord-slots">
        {rows.map((r, k) => (
          <button
            onTouchStart={tapAfterDrag}
            key={k}
            aria-label={'Chord ' + (k + 1) + ' · ' + r.name}
            onClick={() => set(k)}
            aria-pressed={i === k}
            data-current={k === active}
          >
            <span>
              {k + 1} · {r.roman}
              {p.locks.includes(k) && <LockKeyhole size={11} />}
            </span>
            <strong>{r.name}</strong>
          </button>
        ))}
      </div>
      <div className="chord-focus">
        <select
          aria-label={'Degree of chord ' + (i + 1)}
          value={p.degrees[i]}
          onChange={(e) => {
            const degrees = [...p.degrees];
            degrees[i] = +e.target.value;
            change({ degrees, locks: mark(i, true) });
          }}
        >
          {Array.from({ length: 7 }, (_, j) => {
            const { name, roman } = chordInfo(c.key, c.scale, j, p.colour);
            return (
              <option key={j} value={j}>
                {roman} · {name}
              </option>
            );
          })}
        </select>
        <button
          onTouchStart={tapAfterDrag}
          className="utility-button"
          aria-pressed={locked}
          onClick={() => change({ locks: mark(i, !locked) })}
        >
          {locked ? <LockKeyhole size={13} /> : <LockKeyholeOpen size={13} />}
          {locked ? 'Unlock' : 'Lock'} chord {i + 1}
        </button>
        <span>{note.pitches.map(noteName).join(' · ')}</span>
      </div>
      <div className="pattern-graph harmony">
        <ProgressionDisplay rows={rows} active={active} />
      </div>
      <div className="pattern-fields">
        <Choice
          label="Voicing"
          options={colours}
          {...read.field('colour', p.colour)}
          update={(colour) => change({ colour })}
        />
        <Choice
          label="Rhythm"
          options={patterns}
          {...read.field('rhythm', p.rhythm)}
          update={(rhythm) => change({ rhythm })}
        />
        <label>
          Beats / chord
          <select value={p.beats} onChange={(e) => change({ beats: +e.target.value })}>
            {[0.5, 1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
        <Numeric
          label="Repeats"
          value={p.repeats}
          min={1}
          max={32}
          update={(repeats) => change({ repeats }, 'repeats')}
        />
        <Numeric
          label="Start (s)"
          value={p.start}
          min={0}
          max={maxTime}
          step={0.01}
          update={(start) => change({ start }, 'start')}
        />
      </div>
      <div className="pattern-knobs">
        <DeviceControls columns={4}>
          <DeviceKnob
            label="Tension"
            {...read.field('tension', p.tension)}
            min={0}
            max={100}
            unit="%"
            neutral={45}
            update={(tension) => change({ tension }, 'tension')}
          />
          <DeviceKnob
            label="Voice leading"
            {...read.field('leading', p.leading)}
            min={0}
            max={100}
            unit="%"
            neutral={87}
            update={(leading) => change({ leading }, 'leading')}
          />
          <DeviceKnob
            label="Register"
            {...read.field('centre', p.centre)}
            min={43}
            max={81}
            display={noteName(p.centre)}
            neutral={60}
            update={(centre) => change({ centre }, 'centre')}
          />
          <DeviceKnob
            label="Spread"
            {...read.field('spread', p.spread)}
            min={0}
            max={2}
            display={['Close', 'Drop 2', 'Wide'][p.spread]}
            update={(spread) => change({ spread }, 'spread')}
          />
          <DeviceKnob
            label="Strum"
            {...read.field('strum', p.strum)}
            min={-100}
            max={100}
            disabled={arp}
            unit="ms"
            update={(strum) => change({ strum }, 'strum')}
          />
          <DeviceKnob
            label="Gate"
            {...read.field('gate', p.gate)}
            min={5}
            max={150}
            unit="%"
            neutral={94}
            update={(gate) => change({ gate }, 'gate')}
          />
          <DeviceKnob
            label="Velocity"
            {...read.field('velocity', p.velocity)}
            min={1}
            max={127}
            neutral={88}
            update={(velocity) => change({ velocity }, 'velocity')}
          />
        </DeviceControls>
      </div>
      <div className="pattern-seed">
        <Numeric
          label="Seed"
          min={0}
          max={4294967295}
          {...read.field('seed', p.seed)}
          update={(seed) => change({ seed }, 'seed')}
        />
        <button
          onTouchStart={tapAfterDrag}
          className="utility-button"
          data-lane-key={read.key('seed')}
          disabled={read.automated('seed') || !canGenerate}
          onClick={() => newProgression(track)}
        >
          <Dices size={15} />
          Generate progression
        </button>
      </div>
      <p className="studio-note">
        {canGenerate
          ? 'Change a degree to lock it. New progressions keep locked chords.'
          : 'Unlock a chord or choose a freer ending for more variations.'}{' '}
        Play along with the progression on the keys.
      </p>
      <MidiKeyboard track={track} modal />
    </>
  );
}
