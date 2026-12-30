import { midiMotion } from '../../lib/console/midiLanes';
import { useMidiReadout } from './midiReadout';
import { padIndex, padPitch } from '../../lib/console/sampler';
import { isKit } from '../../lib/console/instrument';
import { useMemo, useState, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight, Dices, Music2, Play, Power, Square, Trash2 } from 'lucide-react';
import { blackKey, noteName, percussionName } from '../../lib/console/instrument';
import { clamp, maxTime, type Track } from '../../lib/console/model';
import { useConsole } from '../../lib/console/session';
import { seek, stopConsole, toggleConsole, transport, useTransport } from '../../lib/console/transport';
import {
  replyStart,
  grids,
  starterNames,
  type Chords,
  type Clock,
  type Sequencer,
  type Step,
} from '../../lib/console/midiDevices';
import { Numeric, Choice, names, PitchedRoute } from './PatternFields';
import { SparksEditor } from './SparksEditor';
import { ProgressionEditor } from './ProgressionEditor';
import { progressionDefault, composeDegrees } from '../../lib/console/progression';
import { Dialog } from './Controls';
import { DeviceControls, DeviceKnob } from './DeviceControls';
import { MidiKeyboard, MidiMessage, useComputerKeys } from './MidiKeyboard';
import { chordTitles, editDevice, newSeed, scaleTitles, titles, updateDevices, type Unit } from './midiDeviceEdit';
import { nextSequenceSeed, presetOf, patternFor, fitSteps } from '../../lib/console/variation';
import { ChordDisplay, useStepMarker, useVoicing } from './PatternDisplay';

type Props = { unit: Unit; track: Track; close: () => void };
function ClockPanel({ track, unit, children }: { track: Track; unit: 'sequence' | 'melody'; children: ReactNode }) {
  const device = track.midiDevices[unit];
  const read = useMidiReadout(track, unit);
  const fixedKit = unit === 'melody' && track.midiDevices.melody.part === 'percussion';
  const bpm = useConsole((s) => s.project.bpm);
  const tempo = useConsole(s=>s.project.tempo);
  const beats = useConsole((s) => s.project.beats);
  const after = useMemo(
    () => (unit === 'melody' ? replyStart(track, { bpm, beats, tempo }) : undefined),
    [unit, track.midiDevices.sequence, track.midiDevices.melody?.prompt, track.instrument.notes, bpm, beats, tempo],
  );
  const change = (values: Partial<Clock>, key?: string, generate = false) =>
    editDevice(track, unit, values, key, generate);
  return (
    <>
      <div className="pattern-fields">
        {children}
        <label>
          Rate
          <select
            value={device.division}
            onChange={(e) => change({ division: +e.target.value }, undefined, unit === 'melody')}
          >
            {Object.entries(grids)
              .filter(([k]) => unit === 'sequence' || fixedKit || +k <= 4)
              .map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
          </select>
        </label>
        <Numeric
          label="Repeats"
          min={1}
          max={32}
          value={device.repeats}
          update={(v) => change({ repeats: v }, 'repeats')}
        />
        <div className="pattern-start">
          <Numeric
            label="Start (s)"
            min={0}
            max={maxTime}
            step={0.001}
            value={device.start}
            update={(v) => change({ start: v }, 'start')}
          />
          <button onClick={() => change({ start: clamp(transport().seconds, 0, maxTime) })}>At cursor</button>
          {after !== undefined && after < maxTime && (
            <button
              title={'Start after the prompt at ' + after.toFixed(3) + ' s'}
              onClick={() => change({ start: after })}
            >
              After source
            </button>
          )}
        </div>
      </div>
      <div className="pattern-knobs">
        <DeviceControls columns={4}>
          <DeviceKnob
            label="Gate"
            min={5}
            max={150}
            unit="%"
            neutral={85}
            {...read.field('gate', device.gate)}
            update={(v) => change({ gate: v }, 'gate')}
          />
          <DeviceKnob
            label="Swing"
            min={0}
            max={75}
            unit="%"
            disabled={device.division % 2 !== 0}
            {...read.field('swing', device.swing)}
            update={(v) => change({ swing: v }, 'swing')}
          />
          <DeviceKnob
            label="Transpose"
            min={-36}
            max={36}
            unit="st"
            neutral={0}
            {...(fixedKit ? { value: 0 } : read.field('transpose', device.transpose))}
            disabled={fixedKit}
            update={(v) => change({ transpose: v }, 'transpose')}
          />
          <DeviceKnob
            label="Velocity"
            min={1}
            max={150}
            unit="%"
            neutral={100}
            {...read.field('velocity', device.velocity)}
            update={(v) => change({ velocity: v }, 'velocity')}
          />
        </DeviceControls>
      </div>
      <div className="pattern-seed">
        <Numeric
          label="Seed"
          min={0}
          max={4294967295}
          {...read.field('seed', device.seed)}
          update={(v) => change({ seed: v }, 'seed', unit === 'melody')}
        />
        {unit === 'sequence' && (
          <div className="variation-edit">
            <Numeric
              label="Variation %"
              {...read.field('variation', track.midiDevices.sequence.variation ?? 60)}
              min={0}
              max={100}
              update={(v) => editDevice(track, 'sequence', { variation: v }, 'variation')}
            />
            <button
              className="utility-button"
              disabled={
                read.automated('seed') ||
                !track.midiDevices.sequence.origin ||
                track.midiDevices.sequence.origin.seed === device.seed
              }
              onClick={() => change({ seed: track.midiDevices.sequence.origin.seed })}
            >
              Original
            </button>
          </div>
        )}
        <button
          className="utility-button"
          data-lane-key={read.key('seed')}
          disabled={read.automated('seed')}
          onClick={() => {
            const p = track.instrument.sampler;
            const seed =
              unit === 'melody'
                ? newSeed()
                : nextSequenceSeed(
                    track.midiDevices.sequence,
                    newSeed(),
                    isKit(track.instrument),
                    p?.mode === 'slices' ? p : undefined,
                  );
            change({ seed }, undefined, unit === 'melody');
          }}
        >
          <Dices size={15} />
          {unit === 'melody' ? 'Generate variation' : 'New seed'}
        </button>
      </div>
      {unit === 'sequence' && track.midiDevices.sequence.variation === 0 && (
        <p role="status">Raise Variation above 0% to change the grid with a seed.</p>
      )}
    </>
  );
}

function NoteGrid({ s, track }: { s: Sequencer; track: Track }) {
  const kit = isKit(track.instrument);
  const pads = track.instrument.sampler?.mode === 'slices' ? track.instrument.sampler : undefined;
  const [octave, setBase] = useState(() =>
    pads ? 0 : kit ? 35 : clamp(Math.floor((s.steps.flat()[0]?.pitch ?? 60) / 12) * 12, 0, 115),
  );
  const base = pads ? Math.min(octave, Math.floor((pads.slices.length - 1) / 12) * 12) : octave;
  const inMap = (pitch: number) => !pads || !!pads.slices[padIndex(pads, pitch)];
  const stray = pads && s.steps.some((group) => group.some((n) => !inMap(n.pitch)));
  const [first, page] = useState(0);
  const lo = Math.min(first, Math.floor((s.count - 1) / 16) * 16),
    cols = Math.min(s.count - lo, 16);
  const [current, focus] = useState({ step: lo, pitch: pads ? padPitch(pads, 0) : base });
  const marker = useStepMarker<HTMLDivElement>(
    s,
    s.count,
    lo * 128 + base,
    undefined,
    midiMotion(track.mix.curves).sequence,
  );
  const preset = useMemo(() => presetOf(s), [s.preset, s.origin, s.steps]);
  const change = (patch: Partial<Sequencer>, gesture?: string) => editDevice(track, 'sequence', patch, gesture);
  const step = clamp(current.step, lo, lo + cols - 1),
    pitch = current.pitch;
  const visibleSteps = s.steps.slice(lo, lo + cols);
  // Keep outlying hits visible when the input octave changes. Folding
  // avoids dozens of empty rows between a kick and a pitched accent.
  const bank = pads
    ? pads.slices.slice(base, base + 12).map((_, i) => padPitch(pads, base + i))
    : Array.from({ length: 13 }, (_, n) => base + n);
  const rows = [...new Set([...bank, ...visibleSteps.flat().map((n) => n.pitch)])].sort((a, b) =>
    pads ? padIndex(pads, b) - padIndex(pads, a) : b - a,
  );

  const selection = s.steps[step]?.find((n) => n.pitch === pitch);
  const patchNote = (i: number, n: number, values?: Partial<Step>, gesture?: string) => {
    const steps = Array.from({ length: Math.max(s.count, s.steps.length) }, (_, index) => s.steps[index] ?? []);
    const target = steps[i].find((v) => v.pitch === n);
    if (target)
      steps[i] = values
        ? steps[i].map((v) => (v === target ? { ...v, ...values } : v))
        : steps[i].filter((v) => v !== target);
    else if (steps[i].length < 8)
      steps[i] = steps[i].concat({ pitch: n, velocity: 96, length: 1, chance: 100, ...values });
    else return;
    change({ steps, origin: undefined, preset: undefined, muted: s.muted?.filter((slot) => slot !== i) }, gesture);
  };
  const row = (n: number) => {
    const p = track.instrument.sampler;
    if (p?.mode === 'slices') {
      const i = padIndex(p, n);
      return p.slices[i] ? 'S' + (i + 1) + ' · ' + noteName(n) : noteName(n);
    }
    return kit ? percussionName(n) : noteName(n);
  };
  const label = step + 1 + ' · ' + row(pitch);
  return (
    <>
      <div className="pattern-browser">
        <label>
          Pattern
          <select
            aria-label="Load sequence"
            value={preset ?? ''}
            onChange={(e) => {
              const next = patternFor(e.currentTarget.value as keyof typeof starterNames, pads);
              const p = next.steps.flat()[0]?.pitch;
              change({
                preset: next.preset,
                seed: next.seed,
                origin: undefined,
                steps: next.steps,
                count: next.count,
                muted: undefined,
              });
              setBase(pads ? 0 : kit ? 35 : clamp(Math.floor((p ?? 60) / 12) * 12, 0, 115));
              page(0);
              focus({ step: 0, pitch: p ?? (pads ? padPitch(pads, 0) : 60) });
            }}
          >
            <option value="" disabled>
              Custom
            </option>
            {Object.entries(starterNames).map(([k, v]) => (
              <option value={k} key={k}>
                {v}
              </option>
            ))}
          </select>
        </label>
        {pads ? (
          <div className="pattern-pages">
            {pads.slices.length > 12 && (
              <button aria-label="Earlier slices" disabled={!base} onClick={() => setBase(base - 12)}>
                <ChevronLeft size={16} />
              </button>
            )}
            {pads.slices.length === 1 ? 'Slice 1' : 'Slices ' + (base + 1) + ' – ' + (base + bank.length)}
            {pads.slices.length > 12 && (
              <button
                aria-label="Later slices"
                disabled={base + 12 >= pads.slices.length}
                onClick={() => setBase(base + 12)}
              >
                <ChevronRight size={16} />
              </button>
            )}
          </div>
        ) : (
          <div className="pattern-pages">
            <button aria-label="Lower octave" disabled={!base} onClick={() => setBase(Math.max(0, base - 12))}>
              <ChevronLeft size={16} />
            </button>
            {noteName(base)} – {noteName(base + 12)}
            <button aria-label="Higher octave" disabled={base >= 115} onClick={() => setBase(Math.min(115, base + 12))}>
              <ChevronRight size={16} />
            </button>
          </div>
        )}
        <div className="pattern-pages">
          <button aria-label="Earlier steps" disabled={!lo} onClick={() => page(lo - 16)}>
            <ChevronLeft size={16} />
          </button>
          Steps {lo + 1} – {lo + cols}
          <button aria-label="Later steps" disabled={lo + cols >= s.count} onClick={() => page(lo + 16)}>
            <ChevronRight size={16} />
          </button>
        </div>
      </div>
      {stray && (
        <p className="studio-note">
          Some steps fall outside this slice map.{' '}
          <button
            className="utility-button"
            onClick={() => {
              const steps = fitSteps(s.steps, pads, preset === 'kit');
              change({ steps, origin: undefined });
              setBase(0);
              focus({ step: lo, pitch: steps[lo]?.[0]?.pitch ?? padPitch(pads, 0) });
            }}
          >
            Fit to slices
          </button>
        </p>
      )}
      <div className="draw-sequence" ref={marker}>
        <div
          style={{ gridTemplateColumns: (kit || pads ? '98px' : '46px') + ' repeat(' + cols + ', minmax(29px,1fr))' }}
        >
          <span />
          {Array.from({ length: cols }, (_, i) => (
            <button
              className="step-index"
              key={i}
              data-slot={lo + i}
              aria-label={'Mute step ' + (lo + i + 1)}
              aria-pressed={!!s.muted?.includes(lo + i)}
              title="Mute or restore this step"
              onClick={() =>
                change({
                  muted: s.muted?.includes(lo + i) ? s.muted.filter((n) => n !== lo + i) : [...(s.muted ?? []), lo + i],
                })
              }
            >
              {lo + i + 1}
            </button>
          ))}
          {rows.map((n) => {
            return (
              <div className="step-row" key={n}>
                <span data-black={blackKey(n)} title={row(n)}>
                  {row(n)}
                </span>
                {Array.from({ length: cols }, (_, j) => {
                  const i = lo + j;
                  const group = s.steps[i] ?? [],
                    note = group.find((v) => v.pitch === n),
                    selected = step === i && pitch === n;
                  const title = 'Step ' + (i + 1) + ' · ' + row(n);
                  return (
                    <button
                      key={i}
                      data-beat={i % s.division === 0}
                      data-slot={i}
                      data-muted={s.muted?.includes(i)}
                      data-selected={selected}
                      title={title + (note ? ' · ' + note.velocity + ' · ' + note.chance + '%' : '')}
                      aria-label={title}
                      aria-pressed={!!note}
                      disabled={!note && (!inMap(n) || group.length >= 8)}
                      onClick={(e) => {
                        focus({ step: i, pitch: n });
                        if (!note || (selected && !e.shiftKey)) patchNote(i, n);
                      }}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        focus({ step: i, pitch: n });
                      }}
                    >
                      {note && (
                        <i style={{ opacity: 0.32 + (0.68 * note.velocity) / 127 }}>
                          {note.length > 1 ? note.length : note.chance < 100 ? '%' : ''}
                        </i>
                      )}
                    </button>
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>
      <div className="pattern-note">
        <div>
          <b>{label}</b>
          <button onClick={() => patchNote(step, pitch)} disabled={!selection && s.steps[step]?.length >= 8}>
            {selection ? 'Remove note' : 'Add note'}
          </button>
        </div>
        {selection ? (
          <>
            <Numeric
              label="Hit velocity"
              min={1}
              max={127}
              value={selection.velocity}
              update={(velocity) => patchNote(step, pitch, { velocity }, 'velocity')}
            />
            <Numeric
              label="Hold (steps)"
              min={1}
              max={16}
              value={selection.length}
              update={(length) => patchNote(step, pitch, { length }, 'length')}
            />
            <Numeric
              label="Chance (%)"
              min={0}
              max={100}
              value={selection.chance}
              update={(chance) => patchNote(step, pitch, { chance }, 'chance')}
            />
          </>
        ) : (
          <p>Tap a cell to add a note. Select an existing hit to adjust its velocity, length or chance.</p>
        )}
      </div>
    </>
  );
}

function Sequence({ track }: { track: Track }) {
  const s = track.midiDevices.sequence;
  const read = useMidiReadout(track, 'sequence');
  return (
    <>
      <NoteGrid s={s} track={track} />
      <ClockPanel unit="sequence" track={track}>
        <Numeric
          label="Steps"
          value={s.count}
          min={1}
          max={64}
          update={(count) => editDevice(track, 'sequence', { count }, 'count')}
        />
        <Choice
          label="Order"
          options={{ forward: 'Forward', reverse: 'Reverse', alternate: 'Alternate', shuffle: 'Shuffle' }}
          {...read.field('mode', s.mode)}
          update={(mode) => editDevice(track, 'sequence', { mode })}
        />
      </ClockPanel>
    </>
  );
}
function ChordPanel({ track }: { track: Track }) {
  const c = track.midiDevices.chords;
  const mode = c.mode ?? 'manual';
  const bpmBeats = useConsole((s) => s.project.beats);
  return (
    <>
      <PitchedRoute track={track} />
      <div className="pattern-tabs" role="group" aria-label="Chord mode">
        <button aria-pressed={mode === 'manual'} onClick={() => editDevice(track, 'chords', { mode: 'manual' })}>
          Manual
        </button>
        <button
          aria-pressed={mode === 'progression'}
          onClick={() => {
            const p = { ...progressionDefault, beats: clamp(bpmBeats, 1, 8), seed: newSeed() };
            editDevice(track, 'chords', {
              mode: 'progression',
              progression: c.progression ?? { ...p, degrees: composeDegrees(p, c.scale) },
            });
          }}
        >
          Progression
        </button>
      </div>
      {mode === 'progression' ? <ProgressionEditor track={track} /> : <ManualChord track={track} />}
    </>
  );
}
function ManualChord({ track }: { track: Track }) {
  const c = track.midiDevices.chords;
  const read = useMidiReadout(track, 'chords');
  const shape = read.value('shape', c.shape);
  const [root, set] = useState(60 + c.key);
  const voicing = useVoicing(track, root);
  const change = (patch: Partial<Chords>, key?: string) => editDevice(track, 'chords', patch, key);
  const diatonic = shape === 'diatonic' || shape === 'diatonic7';
  useComputerKeys(track, true);
  return (
    <>
      <div className="pattern-graph">
        <ChordDisplay c={c} {...voicing} />
      </div>
      <div className="pattern-fields">
        <Choice
          label="Shape"
          options={chordTitles}
          {...read.field('shape', c.shape)}
          update={(shape) => change({ shape })}
        />
        {diatonic && (
          <>
            <label data-lane-key={read.key('key')}>
              Key
              <select
                disabled={read.automated('key')}
                value={read.value('key', c.key)}
                onChange={(e) => {
                  change({ key: +e.target.value });
                  set(60 + +e.target.value);
                }}
              >
                {names.map((n, i) => (
                  <option key={n} value={i}>
                    {n}
                  </option>
                ))}
              </select>
            </label>
            <Choice
              label="Scale"
              options={scaleTitles}
              {...read.field('scale', c.scale)}
              update={(scale) => change({ scale })}
            />
          </>
        )}
        <label>
          Example note
          <select value={root} onChange={(e) => set(+e.target.value)}>
            {names.map((n, i) => (
              <option key={n} value={i + 60}>
                {n}4
              </option>
            ))}
          </select>
        </label>
      </div>
      <DeviceControls>
        <DeviceKnob
          label="Inversion"
          min={-3}
          max={3}
          {...read.field('inversion', c.inversion)}
          neutral={0}
          update={(inversion) => change({ inversion }, 'inversion')}
        />
        <DeviceKnob
          label="Spread"
          min={0}
          max={2}
          {...read.field('spread', c.spread)}
          display={['Close', 'Open', 'Wide'][read.value('spread', c.spread)]}
          update={(spread) => change({ spread }, 'spread')}
        />
        <DeviceKnob
          label="Voice velocity"
          min={1}
          max={125}
          {...read.field('level', c.level)}
          neutral={80}
          unit="%"
          update={(level) => change({ level }, 'level')}
        />
      </DeviceControls>
      <p className="studio-note">
        <strong>{voicing.voices.map(noteName).join(' · ')}</strong> · The chord follows live keys, piano roll and
        generators. Recording keeps your original notes.
      </p>
      <MidiKeyboard track={track} modal />
      <MidiMessage />
    </>
  );
}

function Listen({ track, unit }: { track: Track; unit: Unit }) {
  const length = useConsole((s) => s.duration);
  const playing = useTransport((s) => s.phase === 'playing' || s.phase === 'preparing');
  const blocked = useTransport((s) => s.midi || !['playing', 'preparing', 'paused', 'idle'].includes(s.phase));
  return (
    <button
      className="utility-button"
      disabled={blocked || !length}
      onClick={() => {
        if (playing) stopConsole();
        else {
          if (unit !== 'chords') seek(track.midiDevices[unit].start);
          else if (track.midiDevices.chords.mode === 'progression') seek(track.midiDevices.chords.progression.start);
          else if (transport().seconds >= length) seek(0);
          toggleConsole();
        }
      }}
    >
      {playing ? (
        <>
          <Square size={13} fill="currentColor" />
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
export default function PatternEditor({ unit, track, close }: Props) {
  const device = track.midiDevices[unit];
  const read = useMidiReadout(track, unit);
  return (
    <Dialog
      trackId={track.id}
      title={titles[unit]}
      close={close}
      icon={<Music2 />}
      className={unit === 'chords' ? 'pattern-dialog midi-voice' : 'pattern-dialog'}
      footer={
        <>
          <button
            className="utility-button"
            aria-label={'Remove ' + titles[unit]}
            onClick={() => {
              updateDevices(track, { [unit]: undefined }, 'Remove ' + titles[unit]);
              close();
            }}
          >
            <Trash2 size={15} />
            <span>Remove</span>
          </button>
          <button
            className="utility-button"
            aria-label={'Enable ' + titles[unit]}
            data-lane-key={read.key('enabled')}
            disabled={read.automated('enabled')}
            aria-pressed={read.value('enabled', device.enabled)}
            onClick={() => editDevice(track, unit, { enabled: !read.value('enabled', device.enabled) })}
          >
            <Power size={15} />
            {read.value('enabled', device.enabled) ? 'On' : 'Off'}
          </button>
          <div style={{ flex: 1 }} />
          <Listen track={track} unit={unit} />
          <button className="utility-button primary" onClick={close}>
            Done
          </button>
        </>
      }
    >
      {unit === 'sequence' ? (
        <Sequence track={track} />
      ) : unit === 'melody' ? (
        <SparksEditor track={track}>
          <ClockPanel unit="melody" track={track}>
            <Numeric
              label="Steps"
              value={track.midiDevices.melody.tokens.length}
              min={4}
              max={64}
              update={(n) => editDevice(track, 'melody', { tokens: Array(n).fill(0) }, 'count', true)}
            />
          </ClockPanel>
        </SparksEditor>
      ) : (
        <ChordPanel track={track} />
      )}
    </Dialog>
  );
}
