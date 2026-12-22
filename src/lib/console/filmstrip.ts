import type { VideoSource } from '../importAudio';
import { useConsole } from './session';

// Keep just a bounded set of tiny, detached frames (6 MiB). Never retain a
// File, a full frame, or an open decoder in the cache after a row disappears.
const cache = new Map<string, HTMLCanvasElement>();
let nextId = 0;
const files = new WeakMap<File, number>();
const ratios = new WeakMap<File, number>();
export const pictureRatio = (file?: File) => ratios.get(file) ?? 16 / 9;

function thumbSize(w: number, h: number) {
  const scale = Math.min(1, 192 / Math.max(w, h), Math.sqrt((144 * 84) / (w * h)));
  return { width: Math.max(1, Math.floor(w * scale)), height: Math.max(1, Math.floor(h * scale)) };
}
type Tile = { time: number; key: string; draw: (frame: HTMLCanvasElement) => void };

// Undo may briefly remove a lane, and duplicate takes can share one movie.
// Release pixels only when the last reference leaves the open media library.
useConsole.subscribe((now, before) => {
  if (now.library === before.library || !cache.size) return;
  const live = new Set<number>();
  for (const { video } of now.library.values()) {
    const id = video && files.get(video.file);
    if (id) live.add(id);
  }
  for (const [key, frame] of cache) {
    if (live.has(Number(key.slice(0, key.indexOf(':'))))) continue;
    frame.width = 0;
    cache.delete(key);
  }
});

function cached(tile: Tile) {
  const frame = cache.get(tile.key);
  if (!frame) return false;
  cache.delete(tile.key);
  cache.set(tile.key, frame);
  tile.draw(frame);
  return true;
}

function save(tile: Tile, image: CanvasImageSource, w: number, h: number) {
  if (!(w && h)) return;
  const thumb = document.createElement('canvas');
  const { width, height } = thumbSize(w, h);
  thumb.width = width;
  thumb.height = height;
  const ctx = thumb.getContext('2d', { alpha: false });
  ctx.drawImage(image, 0, 0, width, height);
  if (cache.size >= 128) {
    const oldest = cache.keys().next().value;
    cache.get(oldest).width = 0;
    cache.delete(oldest);
  }
  cache.set(tile.key, thumb);
  tile.draw(thumb);
}

async function decodeSamples(source: VideoSource, tiles: Tile[], signal: AbortSignal) {
  const [{ CanvasSink }, { openVideoInput }, head] = await Promise.all([
    import('mediabunny'),
    import('../videoAudio'),
    source.file.slice(0, 65536).arrayBuffer(),
  ]);
  signal.throwIfAborted();
  const input = openVideoInput(source.file, new DataView(head));
  const dispose = () => input.dispose();
  signal.addEventListener('abort', dispose, { once: true });
  let timeout: number;
  const watchdog = () => {
    clearTimeout(timeout);
    timeout = window.setTimeout(dispose, 5000);
  };
  watchdog();
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track || !(await track.canDecode())) return;
    const [first, w, h] = await Promise.all([
      track.getFirstTimestamp(),
      track.getDisplayWidth(),
      track.getDisplayHeight(),
    ]);
    const { width, height } = thumbSize(w, h);
    signal.throwIfAborted();
    // A sorted sparse scan reuses decoded keyframes across neighboring tiles.
    const times = tiles.map((tile) => Math.max(first, tile.time + source.audioStart - source.offset));
    const sink = new CanvasSink(track, { width, height, fit: 'cover', poolSize: 1 });
    let i = 0;
    for await (const frame of sink.canvasesAtTimestamps(times)) {
      signal.throwIfAborted();
      if (frame) save(tiles[i], frame.canvas, width, height);
      i++;
      watchdog();
    }
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', dispose);
    dispose();
  }
}

// Fallback for native-only codecs and browsers without WebCodecs. Never
// call play() on this element, so opening filmstrips cannot change audio I/O.
async function decodeNative(file: File, tiles: Tile[], signal: AbortSignal) {
  const video = document.createElement('video');
  video.muted = video.defaultMuted = video.playsInline = true;
  video.preload = 'auto';
  // WebKit can report HAVE_ENOUGH_DATA and seeked yet draw transparent
  // frames from a detached or display:none video. Keep one 1px render box
  // only during a native thumbnail pass. This element never plays.
  video.setAttribute('aria-hidden', 'true');
  video.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;pointer-events:none';
  video.disablePictureInPicture = video.disableRemotePlayback = true;
  const url = URL.createObjectURL(file);
  const wait = (name: 'loadedmetadata' | 'seeked', start: () => void) =>
    new Promise<void>((resolve, reject) => {
      const stop = () => {
        clearTimeout(timer);
        video.removeEventListener(name, ready);
        video.removeEventListener('error', fail);
        signal.removeEventListener('abort', fail);
      };
      const ready = () => {
        stop();
        resolve();
      };
      const fail = () => {
        stop();
        reject(new Error('Video frame unavailable'));
      };
      const timer = window.setTimeout(fail, 5000);
      video.addEventListener(name, ready);
      video.addEventListener('error', fail);
      signal.addEventListener('abort', fail, { once: true });
      try {
        start();
      } catch {
        fail();
      }
    });
  try {
    document.body.appendChild(video);
    await wait('loadedmetadata', () => {
      video.src = url;
    });
    for (const tile of tiles) {
      signal.throwIfAborted();
      await wait('seeked', () => {
        video.currentTime = Math.max(0, Math.min(tile.time, video.duration - 0.001));
      });
      signal.throwIfAborted();
      if (!video.videoWidth || !video.videoHeight) throw new Error('Video codec unavailable');
      save(tile, video, video.videoWidth, video.videoHeight);
    }
  } finally {
    video.removeAttribute('src');
    video.load();
    video.remove();
    URL.revokeObjectURL(url);
  }
}

async function decode(source: VideoSource, tiles: Tile[], signal: AbortSignal) {
  signal.throwIfAborted();
  tiles = tiles.filter((tile) => !cached(tile));
  if (!tiles.length) return;
  if (source.jpeg && typeof createImageBitmap === 'function') {
    const { frames, rate } = source.jpeg;
    for (const tile of tiles) {
      signal.throwIfAborted();
      const i = Math.min(frames.length - 2, Math.floor(tile.time * rate) * 2);
      const image = await createImageBitmap(source.file.slice(frames[i], frames[i + 1], 'image/jpeg'));
      try {
        signal.throwIfAborted();
        save(tile, image, image.width, image.height);
      } finally {
        image.close();
      }
    }
    return;
  }
  if (typeof VideoDecoder !== 'undefined') {
    await decodeSamples(source, tiles, signal).catch(() => {});
    signal.throwIfAborted();
    tiles = tiles.filter((tile) => !cache.has(tile.key));
  }
  if (tiles.length) await decodeNative(source.file, tiles, signal);
}

// Serialize thumbnail readers across all visible lanes. The active playback
// decoder remains independent. Zoom, scroll and close cancel obsolete reads.
let pending = Promise.resolve();
export function drawFilmstrip(
  source: VideoSource,
  times: number[],
  draw: (index: number, image: HTMLCanvasElement) => void,
  error: () => void,
) {
  const controller = new AbortController();
  const { signal } = controller;
  if (!files.has(source.file)) files.set(source.file, ++nextId);
  const id = files.get(source.file);
  const tiles = times
    .map((time, i) => ({
      time,
      key: id + ':' + Math.round(time * 1000),
      draw: (frame: HTMLCanvasElement) => {
        ratios.set(source.file, frame.width / frame.height);
        draw(i, frame);
      },
    }))
    .filter((tile) => !cached(tile));
  if (!tiles.length) return;
  const timer = window.setTimeout(() => {
    pending = pending
      .then(() => decode(source, tiles, signal))
      .catch(() => {
        if (!signal.aborted) error();
      });
  }, 75);
  return () => {
    clearTimeout(timer);
    controller.abort();
  };
}
