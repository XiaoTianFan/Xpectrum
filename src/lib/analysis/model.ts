export const groups = {
  tonal: 'Pitch & harmony', rhythm: 'Rhythm', level: 'Dynamics',
  spectral: 'Spectrum', timbre: 'Timbre', stereo: 'Stereo',
};
export type Group = keyof typeof groups;
export const allGroups = Object.keys(groups) as Group[];

export const tempoRanges = {
  auto: [48, 210], slow: [48, 100], medium: [80, 160], fast: [120, 210],
} as const;
export type Options = {
  groups: Group[];
  input: 'source' | 'left' | 'right' | 'mid' | 'side';
  stepMs: number;
  gate: number;
  sensitivity: number;
  tempoRange: keyof typeof tempoRanges;
  tempoWindow: number;
};

export const defaults: Options = { groups: allGroups, input: 'source', stepMs: 20, gate: -55, sensitivity: 1,
  tempoRange: 'auto', tempoWindow: 8 };

export const features = {
  pitch: ['Fundamental', 'tonal', 'Hz', '#008261'],
  centroid: ['Spectral centroid', 'spectral', 'Hz', '#a71b82'],
  onsets: ['Onsets', 'rhythm', '', '#a54c00'],
  rolloff: ['85% roll-off', 'spectral', 'Hz', '#6331b6'],
  tempo: ['Tempo', 'rhythm', 'BPM', '#b22340'],
  onsetRate: ['Onset rate', 'rhythm', '/s'],
  pulse: ['Pulse strength', 'rhythm', '%'],
  momentaryLUFS: ['Momentary LUFS', 'level', 'LUFS'],
  shortTermLUFS: ['Short-term LUFS', 'level', 'LUFS'],
  rms: ['RMS', 'level', 'dBFS'],
  peak: ['Sample peak', 'level', 'dBFS'],
  crest: ['Crest factor', 'level', 'dB'],
  zcr: ['Zero crossings', 'level', '%'],
  flux: ['Spectral flux', 'rhythm', ''],
  salience: ['Pitch salience', 'tonal', '%'],
  inharmonicity: ['Inharmonicity', 'tonal', '%'],
  dissonance: ['Dissonance', 'tonal', ''],
  spread: ['Spectral spread', 'spectral', 'Hz'],
  flatness: ['Flatness', 'spectral', '%'],
  entropy: ['Spectral entropy', 'spectral', ''],
  contrast: ['Spectral contrast', 'spectral', 'dB'],
  complexity: ['Spectral peaks', 'spectral', ''],
  bass: ['Bass energy', 'spectral', '%'],
  brightness: ['Brightness', 'spectral', '%'],
  chromaChange: ['Chroma change', 'tonal', ''],
  width: ['Side energy', 'stereo', '%'],
  correlation: ['L/R correlation', 'stereo', ''],
  chroma: ['Chroma', 'tonal', '', 12],
  mel: ['Mel bands', 'timbre', 'dB', 24],
  mfcc: ['MFCC', 'timbre', '', 13],
} as const;
export type Feature = keyof typeof features;
export const loudnessWindows: Partial<Record<Feature, string>> = { momentaryLUFS: '400 ms', shortTermLUFS: '3 s' };
export const ids = Object.keys(features) as Feature[];
export function dimensions(id: Feature) {
  const extra = features[id][3];
  return typeof extra === 'number' ? extra : 1;
}
export function overlay(id: Feature) {
  const extra = features[id][3];
  return typeof extra === 'string' ? extra : null;
}

export type Result = {
  sourceLevel?: import('./trackLevel').TrackLevel;
  options: Options;
  frames: number;
  hop: number;
  window: number;
  rate: number;
  duration: number;
  series: Partial<Record<Feature, Float32Array>>;
  summary: Record<string, number | string>;
  attacks: number[];
};

export const names = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
export function note(hz: number) {
  const midi = Math.round(69 + 12 * Math.log2(hz / 440));
  return names[midi % 12] + (Math.floor(midi / 12) - 1);
}
export function frameAt(result: Result, seconds: number) {
  return Math.min(result.frames - 1, Math.max(0, Math.round(seconds * result.rate / result.hop)));
}
export function reading(result: Result, id: Feature, frame: number) {
  const v = result.series[id];
  if (!v) return '';
  if (id === 'tempo') return v[frame] ? v[frame] + ' BPM' : '—';
  if (id === 'onsets') return v[frame] ? 'Attack' : result.attacks.length + ' total';
  if (id === 'pitch') return v[frame] ? note(v[frame]) + ' · ' + v[frame].toFixed(1) + ' Hz' : '—';
  if (dimensions(id) > 1) return dimensions(id) + (id === 'mfcc' ? ' coeff.' : ' bands');
  const unit = features[id][2];
  if (!Number.isFinite(v[frame])) return '—';
  if (unit === 'LUFS') return v[frame].toFixed(1);
  return v[frame].toFixed(id === 'complexity' ? 0 : unit ? 1 : 3) + (unit ? ' ' + unit : '');
}

export function layout(rate: number, length: number, options: Options) {
  const window = Math.max(512, Math.min(8192, 2 ** Math.round(Math.log2(.046 * rate))));
  // Bound retained feature matrices to about 18 MiB per long recording.
  const hop = Math.max(1, Math.round(rate * options.stepMs / 1000), Math.ceil(length / 60000));
  return { rate, window, hop, frames: Math.ceil(length / hop), duration: length / rate };
}
