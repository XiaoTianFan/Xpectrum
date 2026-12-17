export const meters = {
  levels: { name: 'Levels', description: 'Peak, peak hold and RMS per channel · dBFS', columns: 3 },
  vu: { name: 'VU', description: '300 ms response · 0 VU at −18 dBFS sine', columns: 3 },
  loudness: { name: 'Loudness', description: 'Gated integrated, momentary and short-term · LUFS', columns: 3 },
  correlation: { name: 'Correlation', description: 'Phase agreement from −1 to +1', columns: 3 },
  spectrum: { name: 'Frequency spectrum', description: 'Frequency response and peak hold · dBFS', columns: 6 },
  image: { name: 'Stereo image', description: 'Mid/side vectorscope · mono is vertical', columns: 3 },
  spread: { name: 'Stereo spread', description: 'Side energy as a share of power by frequency', columns: 3 },
  waveform: { name: 'Waveform', description: 'Channel peaks over the last 3 seconds', columns: 4 },
  history: { name: 'Loudness history', description: 'Momentary and short-term levels over 60 seconds', columns: 4 },
  waterfall: { name: 'Live spectrogram', description: 'Frequency over the last 10 seconds', columns: 4 },
  truePeak: { name: 'True peak', description: '4× oversampled peak estimate and session maximum · dBTP', columns: 4 },
  balance: { name: 'Stereo balance', description: 'Left and right power balance over 250 ms', columns: 4 },
  dynamics: { name: 'Dynamics', description: 'Loudness range, crest factor and peak-to-loudness ratio', columns: 4 },
} as const;

export type MeterId = keyof typeof meters;
export const meterIds = Object.keys(meters) as MeterId[];
export const optionalMeters: MeterId[] = ['truePeak', 'balance', 'dynamics'];
export const HISTORY = 600;
export const WAVE_COLUMNS = 600;
export const SPECTRUM_BINS = 512;
export const SPREAD_BANDS = 30;
export const MIN_HZ = 20;
export const maxHz = (rate: number) => Math.min(20000, rate / 2);
