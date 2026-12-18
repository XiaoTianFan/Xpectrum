import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown, RotateCcw, X } from 'lucide-react';
import { meters, type MeterId } from '../../lib/metering/catalog';
import type { MeterEngine } from '../../lib/metering/engine';
import {
  controls, defaults, loudnessReference, maxGateDb, minGateDb, type Field, type Settings,
} from '../../lib/metering/settings';

interface Props {
  id: MeterId;
  engine: MeterEngine;
  settings: Settings;
  rate: number;
  mono: boolean;
  apply: (id: MeterId, next: Settings) => void;
  close: () => void;
}

function showField(id: MeterId, name: string, s: Settings) {
  if (id === 'levels') {
    if (name === 'rmsMs' || name === 'rmsReference') return s.levels.display !== 'peak';
    if (name === 'hold' || name === 'decay') return s.levels.display !== 'rms';
  }
  if (id === 'loudness') {
    if (name === 'target') return s.loudness.reference === 'custom';
    if (name === 'units') return loudnessReference(s.loudness).target !== null;
  }
  if (id === 'correlation' && name === 'bands') return s.correlation.mode === 'bands';
  if (id === 'pitch' && name === 'voices') return s.pitch.mode === 'poly';
  if (id === 'pitch' && name === 'gateDb') return false; // Shown alongside the gate switch.
  if (id === 'image' && name === 'trace') return s.image.mode !== 'polar';
  return true;
}

function explanation(id: MeterId, s: Settings, rate: number, mono: boolean) {
  const channelNote = mono ? 'Mono recordings show a single channel. ' :
    'Mid is (L + R) / 2 and side is (L − R) / 2. ';
  switch (id) {
    case 'levels': return channelNote + 'The sine reference adds 3.01 dB to RMS only.';
    case 'vu': return (s.vu.channels === 'ms' ? channelNote : '') +
      'The reference is the peak level of a sine wave that reads 0 VU. Response sets the time to reach 99% deflection.';
    case 'loudness': return (s.loudness.reference === 'legacy'
      ? 'Ungated integration includes silence and quiet passages.'
      : 'BS.1770 uses K-weighting and excludes quiet blocks from integrated loudness.') +
      ' Response smooths the 400 ms and 3 s readings only. Changing the target keeps your session.';
    case 'correlation': return s.correlation.mode === 'bands'
      ? 'Blue bars show positive correlation and orange bars show negative correlation. Bands with insufficient signal in either channel stay blank.'
      : 'Identical channels read +1. Opposite polarity reads −1. Use Multi-band to find phase issues by frequency.';
    case 'spectrum': return 'Response averages power over time. Smoothing averages neighboring frequencies.' +
      (!s.spectrum.high || s.spectrum.high > rate / 2
        ? ' Nyquist is half the sample rate, ' + rate / 2000 + ' kHz for this source.' : '') +
      (s.spectrum.low >= rate / 2 ? ' This source ends below the chosen range. It displays from 20 Hz when viewed alone.' : '');
    case 'pitch': return (s.pitch.mode === 'poly'
      ? 'Chord mode estimates simultaneous notes. Overlapping harmonics can hide a voice or suggest an extra one.'
      : 'Single note follows the strongest pitch. The tuner shows how sharp or flat it is in cents.') +
      (s.pitch.trail ? ' Blue notes are current. Faded notes show recent changes.' : '');
    case 'image': return s.image.mode === 'xy' ? 'Left runs horizontally and right runs vertically. A rising diagonal indicates matching channels.' :
      s.image.mode === 'polar' ? 'The envelope groups samples by angle. A centered peak indicates mono. Side energy extends toward the edges.' :
      'Matching channels draw vertically. Opposite polarity draws horizontally. Auto fit adjusts to the signal.';
    case 'spread': return 'Each band shows the share of side energy. Mono reads 0, equal uncorrelated channels read 0.5 and opposite polarity reads 1.';
    case 'waveform': return (s.waveform.channels === 'ms' ? channelNote : '') +
      (s.waveform.mode === 'overlay' && !mono ? 'Blue and orange show the two channels on the same scale.' :
        'Display gain magnifies the trace without changing the audio.');
    case 'history': return 'The light trace shows 400 ms momentary loudness. The dark trace shows 3 s short-term loudness.';
    case 'waterfall': return 'The color scale covers the selected floor up to 0 dBFS. Frequency runs vertically on a logarithmic scale.';
    case 'truePeak': return 'The 4× oversampled estimate includes intersample peaks. The marker holds the maximum since reset.';
    case 'balance': return 'Center is equal power. The dB readout shows the level difference between the louder and quieter channel.';
    case 'dynamics': return 'The crest window sets the peak-to-RMS interval. Loudness range and peak-to-loudness ratio (PLR) cover the session since reset.';
  }
}

function NoiseGate({ engine, options, change }: {
  engine: MeterEngine;
  options: Settings['pitch'];
  change: (next: Partial<Settings['pitch']>) => void;
}) {
  const enabled = options.gate === 'on';
  const value = options.gateDb;
  const [peak, setPeak] = useState<number>();
  // Only this control subscribes to level changes, and only while open.
  useEffect(() => {
    let latest: number | undefined;
    let timer = 0;
    const remove = engine.observe(frame => {
      latest = frame?.pitch?.peakDb;
      if (!timer) timer = window.setTimeout(() => {
        setPeak(latest);
        timer = 0;
      }, 150);
    }, 'pitch');
    return () => { window.clearTimeout(timer); remove(); };
  }, [engine]);

  return (
    <>
      <div>
        <label htmlFor="meter-gate">{controls.pitch.gate.label}</label>
        <strong>{enabled ? value + ' dBFS' : 'Off'}</strong>
        <button type="button" role="switch" aria-label="Enable noise gate" aria-checked={enabled} aria-controls="meter-gate"
          onClick={() => change({ gate: enabled ? 'off' : 'on' })}>
          <span />
        </button>
      </div>
      <input type="range" name="gateDb" id="meter-gate" min={minGateDb} max={maxGateDb} step={1}
        value={value} disabled={!enabled} aria-valuetext={value + ' dBFS'}
        aria-describedby="gate-level gate-help" onChange={e => change({ gateDb: e.currentTarget.valueAsNumber })} />
      <div id="gate-level" className="gate-level">
        <span>{peak === undefined ? 'Waiting for audio' : !Number.isFinite(peak) ? 'No tonal signal'
          : 'Strongest tone ' + peak.toFixed(1) + ' dBFS'}</span>
        {enabled && Number.isFinite(peak) && <span>{peak < value ? 'Below gate' : 'Gate open'}</span>}
      </div>
      <div id="gate-help">With only background noise, set the gate a few dB above the strongest tone.</div>
    </>
  );
}

function renderControl(name: string, field: Field, value: string | number, update: (value: string | number) => void) {
  if (field.segmented) return (
    <fieldset key={name} className="option-mode">
      <legend>{field.label}</legend>
      <div>
        {field.choices.map(([v, text]) => (
          <label key={v}>
            <input type="radio" name={name} value={v} checked={value === v} onChange={() => update(v)} />
            <span>{text}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
  return (
    <div className="option-row" key={name} data-wide={field.choices.some(([, text]) => text.length > 13) || undefined}>
      <label htmlFor={'meter-' + name}>{field.label}</label>
      <div>
        <select id={'meter-' + name} name={name} value={value}
          onChange={e => update(field.choices[e.currentTarget.selectedIndex][0])}>
          {field.choices.map(([v, text]) => <option key={v} value={v}>{text}</option>)}
        </select>
        <ChevronDown size={15} aria-hidden="true" />
      </div>
    </div>
  );
}

export function MeterOptions({ id, engine, settings, rate, mono, apply, close }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState(settings);
  // Close before the node is removed so the browser can restore focus
  // to the button that opened this dialog.
  useLayoutEffect(() => {
    const el = dialog.current;
    el.showModal();
    return () => el.close();
  }, []);

  const fields = Object.entries<Field>(controls[id]);
  const cumulative = {
    levels: 'Diamonds show RMS since reset.',
    vu: 'Diamonds show the average rectified level since reset.',
    spectrum: 'Long dashes show average power since reset. The dotted peak trace is independent.',
    spread: 'Long dashes show the ratio of side to total energy since reset. Tall cards mirror the same value on both sides.',
    image: 'A dashed envelope shows the RMS radius in each direction since reset.',
    correlation: 'A diamond or short bars show correlation since reset.',
    balance: 'A diamond shows the balance of total channel energy since reset.',
  };
  const isDefault = fields.every(([key, option]) => draft[id][key] === option.initial);
  return (
    <dialog ref={dialog} aria-labelledby="meter-options-title" className="meter-settings meter-options"
      onCancel={close} onClick={e => { if (e.target === dialog.current) close(); }}>
      <form className="settings-inner" onSubmit={e => { e.preventDefault(); apply(id, draft); close(); }}>
        <div className="settings-heading">
          <h2 id="meter-options-title">{meters[id].name} settings</h2>
          <button type="button" className="meter-icon" aria-label="Close settings" onClick={close}><X size={20} /></button>
        </div>
        <div className="settings-content">
          {fields.filter(([key]) => showField(id, key, draft)).map(([key, field]) => {
            const update = (changes: Partial<Settings[typeof id]>) =>
              setDraft({ ...draft, [id]: { ...draft[id], ...changes } });
            if (id === 'pitch' && key === 'gate') {
              return <div className="noise-gate" key={key}>
                <NoiseGate engine={engine} options={draft.pitch} change={update} />
              </div>;
            }
            return renderControl(key, field, draft[id][key], value => {
              if (id === 'spectrum' && typeof value === 'number') {
                const { high, low } = draft.spectrum;
                if (key === 'low' && high && value >= high) return update({ low: value, high: defaults.spectrum.high });
                if (key === 'high' && value && value <= low) return update({ high: value, low: defaults.spectrum.low });
              }
              update({ [key]: value });
            });
          })}
          <p>{explanation(id, draft, rate, mono)} {cumulative[id]}</p>
        </div>
        <div className="settings-actions">
          <button type="button" disabled={isDefault} className="option-defaults"
            onClick={() => setDraft({ ...draft, [id]: defaults[id] })}>
            <RotateCcw size={14} />Defaults
          </button>
          <button type="button" className="utility-button" onClick={close}>Cancel</button>
          <button type="submit" className="utility-button primary">Apply</button>
        </div>
      </form>
    </dialog>
  );
}
