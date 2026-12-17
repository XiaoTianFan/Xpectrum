export const meters = {
  levels: { name: 'Levels', description: 'Peak and RMS in left/right or mid/side · dBFS', columns: 3 },
  vu: { name: 'VU', description: 'Analog needles with adjustable 0 VU reference', columns: 3 },
  loudness: { name: 'Loudness', description: 'Integrated, momentary and short-term loudness', columns: 3 },
  correlation: { name: 'Correlation', description: 'Phase agreement across the mix or by band', columns: 3 },
  spectrum: { name: 'Frequency spectrum', description: 'Frequency response and peak hold · dBFS', columns: 6 },
  pitch: { name: 'Pitch', description: 'Note names, tuning and chords on a live staff', columns: 3 },
  image: { name: 'Stereo image', description: 'Vectorscope, L/R Lissajous or polar envelope', columns: 3 },
  spread: { name: 'Stereo spread', description: 'Side energy as a share of power by frequency', columns: 3 },
  waveform: { name: 'Waveform', description: 'Stacked channels, overlay or peak envelope', columns: 4 },
  history: { name: 'Loudness history', description: 'Momentary and short-term levels up to 60 seconds', columns: 4 },
  waterfall: { name: 'Live spectrogram', description: 'Scrolling frequency history up to 30 seconds', columns: 4 },
  truePeak: { name: 'True peak', description: '4× oversampled peak estimate and session maximum · dBTP', columns: 4 },
  balance: { name: 'Stereo balance', description: 'Channel balance in percent or decibels', columns: 4 },
  dynamics: { name: 'Dynamics', description: 'Loudness range, crest factor and peak-to-loudness ratio', columns: 4 },
} as const;

export type MeterId = keyof typeof meters;
export const meterIds = Object.keys(meters) as MeterId[];
export const optionalMeters: MeterId[] = ['truePeak', 'balance', 'dynamics'];
export const HISTORY = 600;
export const WAVE_COLUMNS = 600;
export const SPECTRUM_BINS = 512;
export const MIN_HZ = 20;
export const maxHz = (rate: number) => Math.min(20000, rate / 2);
