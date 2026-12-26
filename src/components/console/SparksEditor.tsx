import { useMidiReadout } from './midiReadout';
import { tapAfterDrag } from './Controls';
import type { ReactNode } from 'react';
import { isKit } from '../../lib/console/instrument';
import { newInstrument, noteName, presetName } from '../../lib/console/instrument';
import { clamp, type Track } from '../../lib/console/model';
import { change, useConsole } from '../../lib/console/session';
import type { Melody } from '../../lib/console/midiDevices';
import {
  parts,
  bassStyles,
  drumStyles,
  cymbalChoices,
  ghostLevels,
  contours,
  type SparksOptions,
} from '../../lib/console/sparksTypes';
import { asPart } from '../../lib/console/sparks';
import { scalePitch } from '../../lib/console/tonality';
import { editDevice, scaleTitles } from './midiDeviceEdit';
import { Choice, PitchedRoute } from './PatternFields';
import { PhraseDisplay } from './PatternDisplay';
import { DeviceKnob } from './DeviceControls';
import { X } from 'lucide-react';

export function SparksEditor({ track, children }: { track: Track; children: ReactNode }) {
  const m = track.midiDevices.melody;
  const read = useMidiReadout(track, 'melody');
  const part = m.part ?? 'melody',
    drums = part === 'percussion',
    bass = part === 'bass';
  const tracks = useConsole((s) => s.project.tracks);
  const guides = tracks.filter(
    (t) => t.midiDevices?.chords?.mode === 'progression' && t.midiDevices.chords.progression,
  );
  const kit = isKit(track.instrument);
  const suggested = drums ? 'studio' : bass ? 'finger' : 'grand';
  const generate = (patch: Partial<Melody>, key?: string) => editDevice(track, 'melody', patch, key, true);
  const seq = track.midiDevices.sequence?.steps.some((g) => g.length);
  const empty = (m.prompt === 'recorded' && !track.instrument.notes.length) || (m.prompt === 'sequence' && !seq);
  const bassStyle = m.bassStyle ?? 'anchor';
  function borrow(id: string) {
    const t = guides.find((t) => t.id === id);
    if (!t) return;
    const c = t.midiDevices.chords,
      p = c.progression;
    const length = p.beats * p.degrees.length;
    const division =
      [4, 3, 2, 1].find((n) => n <= m.division && Number.isInteger(n * length) && n * length <= 64) ?? m.division;
    generate({
      guide: { name: t.name.slice(0, 140), degrees: p.degrees, beats: p.beats, start: p.start },
      start: p.start,
      repeats: p.repeats,
      scale: c.scale,
      root: clamp(Math.floor(m.root / 12) * 12 + c.key, 24, 96),
      division,
      tokens: new Array(clamp(Math.round(division * length), 4, 64)).fill(0),
    });
  }
  function knob(key: keyof Melody, label: string, neutral: number, min = 0, max = 100, unit = '%') {
    return (
      <DeviceKnob
        label={label}
        {...read.field(key, (m[key] as number) ?? neutral)}
        neutral={neutral}
        unit={unit}
        min={min}
        max={max}
        update={(v) => editDevice(track, 'melody', { [key]: v }, key, key !== 'feel')}
      />
    );
  }
  return (
    <>
      <div className="pattern-tabs" role="group" aria-label="Sparks part">
        {(Object.keys(parts) as SparksOptions['part'][]).map((k) => (
          <button
            onTouchStart={tapAfterDrag}
            key={k}
            aria-pressed={k === part}
            onClick={() => k !== part && generate(asPart(m, k))}
          >
            {parts[k]}
          </button>
        ))}
      </div>
      <div className="pattern-graph">
        <PhraseDisplay m={m} track={track} />
      </div>
      {!track.instrument.sampler && (drums !== kit || (bass && track.instrument.patch.preset !== 'finger')) && (
        <div className="sparks-route">
          <span>Playing through {presetName(track.instrument.patch.preset)}</span>
          <button
            onTouchStart={tapAfterDrag}
            className="utility-button"
            onClick={() =>
              change(
                track.id,
                { instrument: { ...track.instrument, patch: newInstrument(suggested).patch } },
                'Use ' + presetName(suggested),
              )
            }
          >
            Use {presetName(suggested)}
          </button>
        </div>
      )}
      {!drums ? (
        <PitchedRoute track={track} />
      ) : (
        track.instrument.sampler?.mode === 'slices' && (
          <div className="sparks-route">
            Mapped to the first {Math.min(track.instrument.sampler.slices.length, 8)} sampler pads.
          </div>
        )
      )}
      <div className="pattern-fields sparks-fields">
        <label>
          Start from
          <select value={m.prompt} onChange={(e) => generate({ prompt: e.target.value as Melody['prompt'] })}>
            <option value="fresh">New phrase</option>
            <option value="recorded" disabled={!track.instrument.notes.length}>
              Piano roll
            </option>
            <option value="sequence" disabled={!seq}>
              Step sequencer
            </option>
          </select>
        </label>
        {drums ? (
          <>
            <Choice
              label="Groove"
              options={drumStyles}
              {...read.field('drumStyle', m.drumStyle ?? 'rock')}
              update={(drumStyle) => generate({ drumStyle })}
            />
            <Choice
              label="Timekeeper"
              options={cymbalChoices}
              {...read.field('cymbal', m.cymbal ?? 'auto')}
              update={(cymbal) => generate({ cymbal })}
            />
            <Choice
              label="Ghost notes"
              options={ghostLevels}
              {...read.field('ghosts', m.ghosts ?? 'natural')}
              update={(ghosts) => generate({ ghosts })}
            />
          </>
        ) : (
          <>
            <label data-lane-key={read.key('root')}>
              Tonic
              <select
                disabled={read.automated('root')}
                value={read.value('root', m.root)}
                onChange={(e) => editDevice(track, 'melody', { root: +e.target.value })}
              >
                {Array.from({ length: 73 }, (_, i) => (
                  <option key={i} value={24 + i}>
                    {noteName(i + 24)}
                  </option>
                ))}
              </select>
            </label>
            <Choice
              label="Scale"
              options={scaleTitles}
              {...read.field('scale', m.scale)}
              update={(scale) => generate({ scale })}
            />
            {bass ? (
              <Choice
                label="Style"
                options={bassStyles}
                {...read.field('bassStyle', bassStyle)}
                update={(bassStyle) => generate({ bassStyle })}
              />
            ) : (
              <Choice
                label="Contour"
                options={contours}
                {...read.field('contour', m.contour ?? 'free')}
                update={(contour) => generate({ contour })}
              />
            )}
            {!!guides.length && (
              <label>
                Borrow chords
                <select value="" onChange={(e) => borrow(e.target.value)}>
                  <option value="" disabled>
                    From track…
                  </option>
                  {guides.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </>
        )}
      </div>
      {!drums && m.guide && (
        <div className="sparks-route">
          <span>
            Snapshot of {m.guide.name} ·{' '}
            {m.guide.degrees.map((d) => noteName(scalePitch(m.root, m.scale, d)).replace(/-?\d+$/, '')).join(' – ')} ·{' '}
            {m.guide.beats} beats each
          </span>
          <button
            onTouchStart={tapAfterDrag}
            className="utility-button"
            aria-label="Clear chord guide"
            onClick={() => generate({ guide: undefined })}
          >
            <X size={14} />
          </button>
        </div>
      )}
      <div className="sparks-knobs">
        {knob('temperature', 'Temperature', 95, 25, 170)}
        <DeviceKnob
          label="Density"
          min={1}
          max={5}
          neutral={3}
          {...read.field('density', m.density + 1)}
          update={(v) => generate({ density: v - 1 }, 'density')}
        />
        {drums ? (
          <>
            {knob('anchor', 'Backbeat', 65)}
            {knob('syncopation', 'Offbeats', 50)}
            {knob('fill', 'Fill', 30)}
            {knob('feel', 'Timing feel', 70)}
          </>
        ) : bass ? (
          <>
            {knob('syncopation', 'Offbeats', bassStyle === 'funk' ? 78 : 40)}
            {knob('passing', 'Approach', bassStyle === 'walk' ? 80 : 33)}
            {knob('leaps', 'Octaves', bassStyle === 'octave' ? 80 : 18)}
          </>
        ) : (
          <>
            {knob('span', 'Range ±', 13, 2, 13, ' degrees')}
            {knob('motif', 'Motif', 0)}
            {knob('pull', 'Chord pull', m.guide ? 65 : 0)}
          </>
        )}
      </div>
      {children}
      <p className="studio-note">
        {empty ? 'This source is empty. Variations will start fresh. ' : ''}
        {drums
          ? 'Learned from the Groove MIDI Dataset. Timing feel blends the straight grid with the model’s timing. Use a drum kit for standard drum sounds.'
          : bass
            ? 'Bass lands on chord roots and uses approach notes to lead into the next change.'
            : 'The local melody model learned from OpenScore Lieder. Higher temperature adds variety.'}
        {!drums && !!guides.length
          ? ' Borrow chords copies a progression and its timing. Choose it again to refresh.'
          : ''}
      </p>
    </>
  );
}
