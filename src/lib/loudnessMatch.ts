import type { AppState } from '../store';
import type { PcmAudio } from './dsp/pcm';
import type { TrackLevel } from './analysis/trackLevel';
import { clampGain, maxGainDb, muteDb } from './playbackGain';

export type MatchSource = { id: number; audio: PcmAudio; manual: number; level?: TrackLevel };
export type LoudnessMatch = {
  reference: number;
  target: number;
  reduction: number;
  gains: Map<number, { audio: PcmAudio; db: number }>;
  minTrim: number;
  maxTrim: number;
  trim: number;
  muted: boolean;
};

export function eligible(source: MatchSource) {
  return source.manual > muteDb && Number.isFinite(source.level?.lufs) && Number.isFinite(source.level?.peakDb);
}

const tenth = (db: number) => Math.round(db * 10) / 10;

// Anchor the target to the reference as heard. Compute one common reduction
// instead of independently clipping gains and losing the level match.
export function planMatch(sources: MatchSource[], reference: number, previous?: LoudnessMatch): LoudnessMatch | null {
  const valid = sources.filter(eligible);
  const anchor = valid.find(item => item.id === reference);
  if (!anchor || valid.length < 2) return null;
  const requested = anchor.level.lufs + anchor.manual;
  const gains: LoudnessMatch['gains'] = new Map();
  let low = -Infinity, high = Infinity;
  for (const { id, audio, level } of valid) {
    const db = tenth(requested - level.lufs);
    // Reserve the slider's bottom stop for mute and round headroom down.
    const ceiling = Math.min(maxGainDb, Math.floor(-level.peakDb * 10) / 10);
    low = Math.max(low, tenth(muteDb + .1 - db));
    high = Math.min(high, tenth(ceiling - db));
    gains.set(id, { audio, db });
  }
  if (high < low || low > 0) return null;
  const reduction = Math.max(0, -high);
  for (const gain of gains.values()) gain.db = tenth(gain.db - reduction);
  const minTrim = tenth(low + reduction);
  const maxTrim = tenth(high + reduction);
  const trim = previous?.reference === reference ? Math.max(minTrim, Math.min(maxTrim, previous.trim)) : 0;
  return { reference, target: requested - reduction, reduction, gains, minTrim, maxTrim,
    trim, muted: previous?.muted ?? false };
}

// The underlying volumeDb stays with the document, even across track changes,
// so disabling matching restores every manual fader without a second snapshot.
export function playbackDb(state: AppState) {
  return matchedDb(state.loudnessMatch, state.activeRecording,
    state.audioHistory[state.currentHistoryIndex]?.audioBuffer, state.volumeDb);
}

export function matchedDb(match: LoudnessMatch | null, id: number, audio: PcmAudio, manual: number) {
  const gain = match?.gains.get(id);
  if (match?.muted) return muteDb;
  if (!gain) return manual;
  if (gain.audio !== audio) {
    // Never apply a stale boost to a new edit while its measurement runs.
    return Math.min(0, manual, tenth(gain.db + match.trim));
  }
  return tenth(gain.db + match.trim);
}

export function adjustGain(state: AppState, db: number): Partial<AppState> {
  const match = state.loudnessMatch;
  const gain = match?.gains.get(state.activeRecording);
  if (!gain) return { volumeDb: clampGain(db) };
  if (!Number.isFinite(db)) return {};
  const muted = db <= tenth(gain.db + match.minTrim - .1);
  const trim = muted ? match.trim : Math.min(match.maxTrim, Math.max(match.minTrim, tenth(db - gain.db)));
  return { loudnessMatch: { ...match, muted, trim } };
}

// Unity is an explicit request. Keep the group linked whenever every take
// can follow the reset within its gain range and sample-peak headroom.
export function resetGain(state: AppState): Partial<AppState> {
  const match = state.loudnessMatch;
  const gain = match?.gains.get(state.activeRecording);
  if (gain && -gain.db >= match.minTrim && -gain.db <= match.maxTrim) return adjustGain(state, 0);
  if (gain || match?.muted) return {
    loudnessMatch: null, volumeDb: 0,
    processingWarning: 'Playback reset to 0 dB. Loudness matching turned off because the group could not follow this reset.',
  };
  return { volumeDb: 0 };
}
