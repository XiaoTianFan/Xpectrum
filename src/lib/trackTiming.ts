// An MP4 edit list can put AAC priming before zero. Some decoders have
// already removed it. Never cut that frame twice or pad up to a claimed size.
export function trackBounds(frames: number, rate: number, first: number, end: number | null) {
  const priming = Math.max(0, Math.round(-first * rate));
  const expected = end !== null && end > 0 ? Math.round((end - Math.max(first, 0)) * rate) : 0;
  const start = expected > 0 && frames - priming < expected ? 0 : Math.min(priming, frames);
  const length = frames - start;
  // Other containers can have approximate or stale duration metadata.
  return { start, length: expected > 0 && Math.abs(length - expected) < rate / 4 ? Math.min(length, expected) : length };
}
