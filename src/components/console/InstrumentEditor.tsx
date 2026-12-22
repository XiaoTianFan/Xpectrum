import { useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Piano, RotateCcw } from 'lucide-react';
import { Dialog, Slider, NumberField } from './Controls';
import { change } from '../../lib/console/session';
import type { Track } from '../../lib/console/model';
import {
  instrumentPresets as presets,
  instrumentAutomation,
  newInstrument,
  noteName,
  percussionName,
  waveforms,
  kits,
  filterModes,
  maxVoices,
  type SynthParameter,
  type SynthPatch,
} from '../../lib/console/instrument';
import { Synth } from '../../lib/console/synth';
import { usePerformance } from '../../lib/console/midiPerformance';
import { MidiKeyboard, MidiMessage, useComputerKeys } from './MidiKeyboard';

const groups = [...new Set(presets.map((p) => p.group))];
const sections = {
  Voice: ['balance', 'interval', 'detune', 'pitch', 'spread', 'volume', 'sensitivity'],
  Envelope: ['attack', 'decay', 'sustain', 'release', 'cutoff', 'resonance', 'filterAmount', 'tracking'],
  Modulation: ['fm', 'ratio', 'fmDecay', 'noise', 'noiseDecay', 'sweep', 'sweepTime', 'rate', 'vibrato', 'tremolo'],
} satisfies Record<string, SynthParameter[]>;
const names: Record<string, string> = {
  saw: 'Sawtooth',
  reed: 'Reed',
  lowpass: 'Low pass',
  highpass: 'High pass',
  bandpass: 'Band pass',
  off: 'Off',
};
const options = { a: waveforms, b: waveforms, filter: filterModes, kit: kits };
const labels = { a: 'Oscillator A', b: 'Oscillator B', filter: 'Filter', kit: 'Percussion map' };

function SoundGraph({ track }: { track: Track }) {
  const { patch } = track.instrument;
  const drum = patch.kit !== 'off';
  const pitch = usePerformance((s) => s.held.find((h) => h.track === track.id)?.event.pitch ?? (drum ? 36 : 60));
  const synth = useMemo(() => new Synth(48000), []);
  const wave = useMemo(() => {
    const n = 1152;
    const l = new Float64Array(n),
      r = new Float64Array(n);
    const start = Math.round(48 * patch.attack);
    synth.configure({ patch, notes: [{ id: 'preview', pitch, start: 0, duration: 8, velocity: 100 }] });
    synth.seek();
    synth.render(l, r, start, n);
    const scale =
      24 /
      Math.max(
        0.001,
        l.reduce((a, b) => Math.max(a, Math.abs(b)), 0),
      );
    let path = '';
    for (let i = 0; i < n; i += 3) path += (i ? 'L' : 'M') + i / 3 + ' ' + (29 - scale * l[i]).toFixed(2);
    return path;
  }, [synth, patch, pitch]);
  const a = 15 + Math.sqrt(patch.attack),
    d = a + 38 + Math.sqrt(patch.decay),
    s = d + 65;
  const r = s + 38 + Math.sqrt(patch.release);
  const at = (x: number) => (x * 383) / r;
  const sustain = 54 - 0.49 * patch.sustain;
  const points = ['M0 54', 'L' + at(a) + ' 5'];
  for (let i = 1; i <= 36; i++)
    points.push('L' + at(a + ((d - a) * i) / 36) + ' ' + (sustain + (5 - sustain) * 0.001 ** (i / 36)));
  points.push('L' + at(s) + ' ' + sustain);
  for (let i = 1; i <= 36; i++)
    points.push('L' + at(s + ((r - s) * i) / 36) + ' ' + (54 + (sustain - 54) * 0.001 ** (i / 36)));
  return (
    <div className="midi-sound-graphs">
      <figure>
        <figcaption>Wave · {drum ? percussionName(pitch) : noteName(pitch)}</figcaption>
        <svg viewBox="0 0 384 58" preserveAspectRatio="none" aria-label="Synthesized waveform at attack peak">
          <path d="M0 29h384" stroke="#d4d0c9" />
          <path d={wave} stroke="currentColor" fill="none" vectorEffect="non-scaling-stroke" strokeWidth="1.35" />
        </svg>
      </figure>
      <figure>
        <figcaption>Amplitude envelope</figcaption>
        <svg viewBox="0 0 384 58" preserveAspectRatio="none" aria-label="Attack, decay, sustain and release">
          {[a, d, s].map((x) => (
            <line key={x} x1={at(x)} x2={at(x)} y1="0" y2="58" stroke="#c4c0ba" strokeDasharray="3 3" />
          ))}
          <path
            d={points.join(' ')}
            stroke="currentColor"
            fill="#0035bd12"
            strokeWidth="1.5"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
      </figure>
    </div>
  );
}

export default function InstrumentEditor({ track, close }: { track: Track; close: () => void }) {
  const [section, setSection] = useState<keyof typeof sections>('Voice');
  useComputerKeys(track, true);
  const { patch } = track.instrument;
  const factory = newInstrument(patch.preset).patch;
  const index = presets.findIndex((p) => p.id === patch.preset);
  function update(edit: Partial<SynthPatch>, gesture?: string) {
    change(
      track.id,
      { instrument: { ...track.instrument, patch: { ...patch, ...edit } } },
      'Edit synthesizer',
      gesture,
    );
  }
  function next(direction: number) {
    update(presets[(index + direction + presets.length) % presets.length].patch);
  }
  function choose(key: keyof typeof options) {
    return (
      <label>
        {labels[key]}
        <select aria-label={labels[key]} value={patch[key]} onChange={(e) => update({ [key]: e.target.value })}>
          {options[key].map((value: string) => (
            <option key={value} value={value}>
              {names[value] ?? value[0].toUpperCase() + value.slice(1)}
            </option>
          ))}
        </select>
      </label>
    );
  }
  return (
    <Dialog
      title={'Synthesizer · ' + track.name}
      icon={<Piano size={20} />}
      close={close}
      className="midi-voice"
      footer={
        <div>
          <MidiMessage />
          <MidiKeyboard track={track} modal />
        </div>
      }
    >
      <div className="midi-voice-presets">
        <button className="midi-ops" onClick={() => next(-1)} aria-label="Previous preset">
          <ChevronLeft size={16} />
        </button>
        <select
          aria-label="Instrument preset"
          value={patch.preset}
          onChange={(e) => update(newInstrument(e.target.value).patch)}
        >
          {groups.map((g) => (
            <optgroup key={g} label={g}>
              {presets
                .filter((p) => p.group === g)
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
            </optgroup>
          ))}
        </select>
        <button className="midi-ops" onClick={() => next(1)} aria-label="Next preset">
          <ChevronRight size={16} />
        </button>
        <button className="midi-ops" onClick={() => update(factory)} title="Restore preset">
          <RotateCcw size={14} />
          Reset
        </button>
      </div>
      <SoundGraph track={track} />
      <div className="midi-tabs" role="group" aria-label="Synthesizer section">
        {(Object.keys(sections) as (keyof typeof sections)[]).map((name) => (
          <button key={name} aria-pressed={name === section} onClick={() => setSection(name)}>
            {name}
          </button>
        ))}
      </div>
      <div className="midi-voice-controls">
        {section === 'Voice' && (
          <>
            {choose('a')}
            {choose('b')}
            {choose('kit')}
            <NumberField
              label="Polyphony"
              min={1}
              max={maxVoices}
              value={patch.polyphony}
              step={1}
              precision={0}
              neutral={factory.polyphony}
              update={(v) => update({ polyphony: Math.round(v) })}
            />
          </>
        )}
        {section === 'Envelope' && choose('filter')}
        {sections[section].map((parameter) => {
          const { key, ...p } = instrumentAutomation.find((item) => item.key === parameter);
          const disabled = ['cutoff', 'filterAmount', 'tracking', 'resonance'].includes(key) && patch.filter === 'off';
          return (
            <Slider
              {...p}
              key={key}
              disabled={disabled}
              value={patch[key]}
              neutral={factory[key]}
              update={(v) => update({ [key]: v }, 'synth:' + track.id + ':' + key)}
            />
          );
        })}
      </div>
      {section === 'Modulation' && (
        <p className="midi-help">Set FM decay or noise decay to zero for continuous modulation.</p>
      )}
    </Dialog>
  );
}
