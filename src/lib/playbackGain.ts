// Playback gain is independent from spectral edits, file analysis and export.
// Reserve the slider's bottom stop for silence.
export const muteDb = -60;
export const maxGainDb = 12;

export function clampGain(db: number) {
  return Number.isFinite(db) ? Math.max(muteDb, Math.min(maxGainDb, Math.round(db * 10) / 10)) : 0;
}

export function amplitude(db: number) {
  return db <= muteDb ? 0 : 10 ** (db / 20);
}

export function gainLabel(db: number) {
  return db <= muteDb ? '−∞ dB' : (db > 0 ? '+' : '') + db.toFixed(1) + ' dB';
}
