import type { Dereverb } from './envelope';

export type RoomProfile = {
  // An empty estimate means there was insufficient decay evidence.
  decay: number;
  early: number;
  confidence: number;
  bands: { hz: number; decay: number; level: number; reliability: number }[];
  measured?: { step: number; peaks: number[] };
};
export type Reflection = { ms: number; db: number };
export type RoomEvidence = { tap?: Reflection; weak: boolean };

export const unit = (v: number) => Math.max(0, Math.min(1, v));

export function roomSettings(opt: Dereverb, profile?: RoomProfile): Dereverb {
  return opt.mode === 'auto' && profile?.decay ? { ...opt, decay: profile.decay, early: profile.early } : opt;
}

// Smooth in log frequency and log decay time. The same band estimates
// drive the impulse envelope in the UI and the late-field filter.
export function roomBands(profile: RoomProfile, opt: Dereverb) {
  const { decay, smoothing } = roomSettings(opt, profile);
  const spread = (smoothing / 100) ** 1.4 * 2.7;
  const mix = opt.mode === 'manual' ? 0 : unit(profile.confidence * 1.6);
  return profile.bands.map(({ hz }, i) => {
    let sum = 0,
      d = 0,
      v = 0;
    for (let j = 0; j < profile.bands.length; j++) {
      const f = profile.bands[j];
      const w = (i === j ? 1 : spread ? Math.exp(-0.5 * ((i - j) / spread) ** 2) : 0) * Math.max(0.08, f.reliability);
      sum += w;
      d += w * Math.log(f.decay / profile.decay);
      v += w * f.level;
    }
    return { hz, decay: Math.max(110, Math.min(5500, decay * Math.exp((mix * d) / sum))), level: v / sum };
  });
}

export function decayAt(bands: ReturnType<typeof roomBands>, hz: number) {
  if (hz <= bands[0].hz) return bands[0].decay;
  const pos = Math.log2(hz / bands[0].hz);
  const i = Math.floor(pos);
  if (i >= bands.length - 1) return bands.at(-1).decay;
  return bands[i].decay * (1 - pos + i) + bands[i + 1].decay * (pos - i);
}

export function responseAt(bands: ReturnType<typeof roomBands>, ms: number) {
  if (!bands.length) return -140;
  let power = 0;
  for (const b of bands) power += 10 ** ((b.level - (60 * ms) / b.decay) / 10);
  return 10 * Math.log10(Math.max(1e-14, power / bands.length));
}
