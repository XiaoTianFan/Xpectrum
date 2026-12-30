// Coordinates always belong to the timeline. Scroll reveals existing pixels,
// and only crossing a bucket boundary should change the virtualized rows.
export const scrollBucket = 384;
const tileWidth = 1536;
export function paintWindow(offset: number, visible: number, length: number) {
  const bucket = Math.max(0, Math.floor(offset / scrollBucket) * scrollBucket);
  const left = Math.max(0, bucket - scrollBucket);
  const right = Math.min(length, bucket + visible + 2 * scrollBucket);
  return { left, width: Math.max(1, right - left) };
}

// Integer, clip-relative tile boundaries. The same backing store is never
// moved to represent a different range of samples while a draw is queued.
export function paintTiles(from: number, to: number, length: number) {
  const spans: { left: number; width: number }[] = [];
  if (from >= to || length <= 0) return spans;
  const limit = Math.min(to, length);
  for (let x = Math.max(0, Math.floor(from / tileWidth) * tileWidth); x < limit; x += tileWidth)
    spans.push({ left: x, width: Math.min(length - x, tileWidth) });
  return spans;
}
