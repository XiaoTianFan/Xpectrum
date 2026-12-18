import { meterIds, type MeterId } from './catalog';

type Value = number | string;
export type Field<T extends Value = Value> = {
  label: string;
  initial: T;
  choices: readonly (readonly [T, string])[];
  segmented?: boolean;
};

function field<T extends Value>(label: string, initial: T, choices: Field<T>['choices'], segmented = false): Field<T> {
  return { label, initial, choices, segmented };
}

function units(label: string, initial: number, values: number[], unit: string) {
  return field(label, initial, values.map(n => [n, n + ' ' + unit]));
}

const response = (initial: number) => units('Response', initial, [50, 100, 160, 250, 500, 1000], 'ms');
const cumulative = field('Cumulative mode', 'off', [['off', 'Off'], ['on', 'On']], true);
const channels = field('Channels', 'lr', [['lr', 'Left / Right'], ['ms', 'Mid / Side']], true);
const decay = units('Peak decay', 30, [12, 24, 30, 48, 60], 'dB/s');
const timeAveraging = field('Response', 0, [[0, 'Instant'], [100, '100 ms'], [250, '250 ms'], [500, '500 ms'], [1000, '1 s']]);
const scaleFloor = units('Display floor', -96, [-48, -60, -72, -96, -120], 'dBFS');
const bandCount = (n: number) => units('Frequency bands', n, [3, 6, 10, 15, 30], 'bands');
const gain = (auto: boolean) => field<string | number>('Display gain', auto ? 'auto' : 0, [
  ...auto ? [['auto', 'Auto fit'] as const] : [], [0, '0 dB'], [6, '+6 dB'], [12, '+12 dB'], [18, '+18 dB'],
]);

export const minGateDb = -78;
export const maxGateDb = -6;

// A single set of allowed values drives both the controls and storage validation.
// Presentation choices never alter the playback graph or the source document.
export const controls = {
  levels: {
    channels,
    display: field('Readout', 'both', [['both', 'Peak + RMS'], ['peak', 'Peak'], ['rms', 'RMS']], true),
    rmsMs: units('RMS response', 300, [50, 100, 300, 600, 1000], 'ms'),
    rmsReference: field('RMS reference', 'peak', [['peak', 'Digital peak'], ['sine', 'Full-scale sine (+3.01 dB)']]),
    hold: field('Peak hold', 1.5, [[0, 'Off'], [0.5, '0.5 s'], [1.5, '1.5 s'], [3, '3 s'], [-1, 'Until reset']]),
    decay,
    floor: units('Display floor', -60, [-36, -48, -60, -90], 'dBFS'),
    cumulative,
  },
  vu: {
    channels,
    reference: units('0 VU reference', -18, [-24, -20, -18, -16, -14, -12], 'dBFS'),
    response: units('Response', 300, [100, 150, 300, 600, 1000], 'ms'),
    cumulative,
  },
  loudness: {
    primary: field('Main window', 'integrated', [
      ['integrated', 'Integrated · session'], ['momentary', 'Momentary · 400 ms'], ['shortTerm', 'Short-term · 3 s'],
    ]),
    response: timeAveraging,
    reference: field('Standard / target', 'itu', [
      ['itu', 'ITU-R BS.1770 · gated'], ['legacy', 'BS.1770-1 · ungated'], ['ebu', 'EBU R128 · −23 LUFS'],
      ['atsc', 'ATSC A/85 · −24 LKFS'], ['stream', 'Streaming · −14 LUFS'], ['custom', 'Custom target'],
    ]),
    target: units('Custom target', -16, Array.from({ length: 32 }, (_, i) => i - 36), 'LUFS'),
    units: field('Readout', 'absolute', [['absolute', 'Absolute'], ['relative', 'LU from target']], true),
  },
  correlation: {
    mode: field('Mode', 'wide', [['wide', 'Full band'], ['bands', 'Multi-band']], true),
    bands: bandCount(10),
    response: response(250),
    cumulative,
  },
  spectrum: {
    axis: field('Frequency axis', 'log', [['log', 'Log'], ['linear', 'Linear'], ['mel', 'Mel']], true),
    low: units('Low frequency', 20, [20, 40, 80, 100, 200, 500, 1000, 2000, 4000, 8000, 12000, 15000, 16000], 'Hz'),
    high: field<number>('High frequency', 20000, [
      [2000, '2000 Hz'], [4000, '4000 Hz'], [8000, '8000 Hz'], [10000, '10000 Hz'],
      [16000, '16000 Hz'], [20000, '20000 Hz'], [0, 'Full · Nyquist'],
    ]),
    response: timeAveraging,
    smoothing: field('Smoothing', 0, [
      [0, 'Off'], [24, '1/24 octave'], [12, '1/12 octave'], [6, '1/6 octave'], [3, '1/3 octave'], [1, '1 octave'],
    ]),
    floor: scaleFloor,
    hold: field('Peak trace', 'decay', [['off', 'Off'], ['decay', 'Decay'], ['max', 'Hold']], true),
    cumulative,
  },
  pitch: {
    mode: field('Detection', 'poly', [['poly', 'Chords'], ['solo', 'Single note']], true),
    gate: field('Noise gate', 'on', [['on', 'On'], ['off', 'Off']]),
    gateDb: units('Threshold', -54,
      Array.from({ length: maxGateDb - minGateDb + 1 }, (_, i) => minGateDb + i), 'dBFS'),
    voices: field('Voice limit', 6, [2, 3, 4, 5, 6].map(n => [n, n + ' notes'])),
    tuning: units('A4 reference', 440, [415, ...Array.from({ length: 21 }, (_, i) => 430 + i), 466], 'Hz'),
    spelling: field('Accidentals', 'auto', [['auto', 'Auto'], ['sharp', '♯ Sharps'], ['flat', '♭ Flats']], true),
    clef: field('Clef', 'auto', [['auto', 'Automatic'], ['treble', 'Treble'], ['bass', 'Bass'], ['grand', 'Grand staff']]),
    trail: field('Staff history', 6, [[0, 'Current only'], [3, 'Last 3 changes'], [6, 'Last 6 changes']]),
    response: field('Response', 60, [[0, 'Fast'], [60, 'Balanced'], [140, 'Steady']], true),
  },
  image: {
    mode: field('Rendering', 'vector', [['vector', 'Vectorscope'], ['xy', 'L/R Lissajous'], ['polar', 'Polar envelope']]),
    gain: gain(true),
    trace: field('Trace', 'both', [['dots', 'Points'], ['line', 'Line'], ['both', 'Both']], true),
    cumulative,
  },
  spread: {
    style: field('Rendering', 'bars', [['bars', 'Bars'], ['line', 'Line']], true),
    bands: bandCount(30),
    response: response(160),
    cumulative,
  },
  waveform: {
    mode: field('Rendering', 'split', [['split', 'Stacked'], ['overlay', 'Overlay'], ['envelope', 'Peak envelope']]),
    channels,
    seconds: units('Time window', 3, [1, 3, 5, 10], 's'),
    gain: gain(false),
  },
  history: {
    series: field('Traces', 'both', [['both', 'Both'], ['momentary', 'Momentary'], ['shortTerm', 'Short-term']]),
    seconds: field('Time window', 0, [[0, 'Auto · up to 60 s'], [5, '5 s'], [10, '10 s'], [20, '20 s'], [30, '30 s'], [60, '60 s']]),
    floor: field('Display floor', 0, [[0, 'Auto'], [-24, '−24 LUFS'], [-36, '−36 LUFS'], [-48, '−48 LUFS'], [-72, '−72 LUFS']]),
  },
  waterfall: {
    palette: field('Color scale', 'blue', [['blue', 'Blue'], ['heat', 'Heat'], ['gray', 'Grayscale']], true),
    seconds: units('Time window', 10, [5, 10, 20, 30], 's'),
    floor: scaleFloor,
  },
  truePeak: {
    readout: field('Readout', 'max', [['max', 'Maximum'], ['current', 'Current']], true),
    threshold: units('Warning level', -1, [-3, -2, -1, -0.5, 0], 'dBTP'),
    decay,
  },
  balance: {
    readout: field('Readout', 'percent', [['percent', 'Power %'], ['db', 'Difference in dB']], true),
    response: response(250),
    cumulative,
  },
  dynamics: {
    primary: field('Main readout', 'range', [
      ['range', 'Loudness range'], ['crest', 'Crest factor'], ['plr', 'Peak-to-loudness ratio'],
    ]),
    crestMs: units('Crest window', 400, [100, 200, 400, 1000, 3000], 'ms'),
  },
} satisfies Record<MeterId, Record<string, Field>>;

export type Settings = {
  [M in MeterId]: { [P in keyof typeof controls[M]]: (typeof controls[M])[P] extends Field<infer T> ? T : never };
};

export const settingsKey = 'xpectrum.meter-settings.v1';

function validate(data: unknown): Settings {
  const result = {} as Settings;
  for (const id of meterIds) {
    const values: Record<string, Value> = {};
    for (const [key, option] of Object.entries<Field>(controls[id])) {
      const value = data?.[id]?.[key];
      values[key] = option.choices.some(([v]) => v === value) ? value : option.initial;
    }
    Object.assign(result, { [id]: values });
  }
  if (result.spectrum.high && result.spectrum.low >= result.spectrum.high) {
    result.spectrum.low = controls.spectrum.low.initial;
  }
  return result;
}

export const defaults = validate(null);

export function readSettings(): Settings {
  try {
    return validate(JSON.parse(localStorage.getItem(settingsKey) || 'null'));
  } catch {
    return defaults;
  }
}

// These change the meaning or shape of existing samples. Display-only changes
// (especially window selection and loudness targets) keep the measurement.
export function needsFreshSamples(id: MeterId, before: Settings, after: Settings) {
  switch (id) {
    case 'levels': case 'vu': return before[id].channels !== after[id].channels;
    case 'waveform': return before.waveform.channels !== after.waveform.channels ||
      before.waveform.seconds !== after.waveform.seconds;
    case 'correlation': return before.correlation.mode !== after.correlation.mode ||
      before.correlation.bands !== after.correlation.bands;
    case 'pitch': return before.pitch.gate !== after.pitch.gate || before.pitch.gateDb !== after.pitch.gateDb;
    case 'spread': return before.spread.bands !== after.spread.bands;
    case 'spectrum': {
      const a = before.spectrum, b = after.spectrum;
      return a.axis !== b.axis || a.low !== b.low || a.high !== b.high || a.smoothing !== b.smoothing;
    }
    default: return false;
  }
}

export function loudnessReference(options: Settings['loudness']) {
  const target = { itu: null, legacy: null, ebu: -23, atsc: -24, stream: -14, custom: options.target }[options.reference];
  const relative = target !== null && options.units === 'relative';
  const unit = options.reference === 'atsc' || options.reference === 'legacy' ? 'LKFS' : 'LUFS';
  return { target, unit, relative };
}
