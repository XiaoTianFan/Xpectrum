import { Loudness } from '../metering/loudness';

export type TrackLevel = { lufs: number; peakDb: number };

// Run the same K weighting and absolute/relative gates as Analysis without
// calculating spectra, storing feature lanes or making a full copy of a take.
export function levelScan(rate: number) {
  const meter = new Loudness(rate, 'offline');
  let peak = 0;
  return {
    push(planes: Float32Array[]) {
      meter.push(planes[0], planes[1], false, 0, 0);
      for (const channel of planes) {
        for (let i = 0; i < channel.length; i++) peak = Math.max(peak, Math.abs(channel[i]));
      }
    },
    finish(): TrackLevel {
      return { lufs: meter.snapshot(false).integrated, peakDb: 20 * Math.log10(peak) };
    },
  };
}
