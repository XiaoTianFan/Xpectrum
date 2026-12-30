import { CanvasSink } from 'mediabunny';
import { openVideoInput } from '../videoAudio';
import { film, measureFrame, frameWidth, frameHeight } from './videoMap';
import { clamp, limits, type Report } from './model';
import type { MotionJpeg } from '../aviAudio';

type Capture = (i: number, frame: CanvasImageSource, aspect: number) => void;
export type Range = { from: number; to: number };
const failure = 'This browser could not decode the picture. Try H.264 MP4 or a supported WebM file.';

function wait(video: HTMLVideoElement, event: string, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const ok = () => finish();
    const fail = () => finish(signal.aborted ? signal.reason : Error(failure));
    function finish(error?: Error) {
      clearTimeout(timer);
      video.removeEventListener(event, ok);
      video.removeEventListener('error', fail);
      signal.removeEventListener('abort', fail);
      if (error) reject(error);
      else resolve();
    }
    const timer = setTimeout(fail, 15000);
    video.addEventListener(event, ok, { once: true });
    video.addEventListener('error', fail, { once: true });
    signal.addEventListener('abort', fail, { once: true });
  });
}

// Native seeking is a fallback for browsers that play a container but
// don't expose a WebCodecs decoder. Never call play() or attach its audio.
async function native(file: File, signal: AbortSignal, range?: Range, count = 0, take?: Capture) {
  signal.throwIfAborted();
  const video = document.createElement('video');
  const url = URL.createObjectURL(file);
  try {
    video.preload = 'auto';
    video.muted = true;
    video.playsInline = true;
    const ready = wait(video, 'loadedmetadata', signal);
    video.src = url;
    await ready;
    if (!video.videoWidth || !video.videoHeight || !Number.isFinite(video.duration)) throw Error(failure);
    if (range && take) {
      for (let i = 0; i < count; i++) {
        signal.throwIfAborted();
        const time = range.from + ((i + 0.5) * (range.to - range.from)) / count;
        const sought = wait(video, 'seeked', signal);
        video.currentTime = Math.min(video.duration - 0.0001, time);
        await sought;
        if (video.readyState < 2) await wait(video, 'loadeddata', signal);
        take(i, video, video.videoWidth / video.videoHeight);
      }
    }
    return video.duration;
  } finally {
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  }
}

const indexes = new WeakMap<File, MotionJpeg>();
async function readAvi(
  file: File,
  head: DataView,
  signal: AbortSignal,
  range: Range,
  count: number,
  take: Capture,
) {
  const { aviPictures } = await import('../aviAudio');
  const jpeg = indexes.get(file) ?? (await aviPictures(file, head, signal));
  if (!jpeg) return;
  indexes.set(file, jpeg);
  const { frames, rate } = jpeg;
  const duration = frames.length / (2 * rate);
  if (!range) return duration;
  let image: ImageBitmap,
    last = -1;
  try {
    for (let i = 0; i < count; i++) {
      signal.throwIfAborted();
      const time = range.from + ((i + 0.5) * (range.to - range.from)) / count;
      const k = Math.min(frames.length - 2, 2 * Math.floor(time * rate));
      if (k !== last) {
        image?.close();
        image = await createImageBitmap(file.slice(frames[k], frames[k + 1], 'image/jpeg'));
        last = k;
      }
      take(i, image, image.width / image.height);
    }
  } finally {
    image?.close();
  }
  return duration;
}

async function decode(file: File, signal: AbortSignal, range?: Range, count = 0, take?: Capture) {
  const head = new DataView(await file.slice(0, 65536).arrayBuffer());
  signal.throwIfAborted();
  // Never feed playlists or externally referenced URLs to a media element.
  if (
    head.byteLength < 12 ||
    /^\s*(?:#EXTM3U|<|\[playlist\])/i.test(
      new TextDecoder().decode(new Uint8Array(head.buffer, 0, Math.min(256, head.byteLength))),
    )
  )
    throw Error(failure);
  if (head.getUint32(0) === 0x52494646 && head.getUint32(8) === 0x41564920) {
    const length = await readAvi(file, head, signal, range, count, take);
    if (length) return length;
    return native(file, signal, range, count, take);
  }
  const input = openVideoInput(file, head);
  const cancel = () => input.dispose();
  signal.addEventListener('abort', cancel, { once: true });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw Error(failure);
    const start = await track.getFirstTimestamp();
    if (!range) {
      const duration = (await track.computeDuration()) - start;
      if (!(duration > 0 && Number.isFinite(duration))) throw Error(failure);
      return duration;
    }
    if (!(await track.canDecode())) throw Error(failure);
    const times = Array.from(
      { length: count },
      (_, i) => start + range.from + ((i + 0.5) * (range.to - range.from)) / count,
    );
    const aspect = (await track.getDisplayWidth()) / (await track.getDisplayHeight());
    const sink = new CanvasSink(track, { width: frameWidth, height: frameHeight, fit: 'fill', poolSize: 2 });
    let index = 0;
    let lastYield = performance.now();
    for await (const result of sink.canvasesAtTimestamps(times)) {
      signal.throwIfAborted();
      if (!result) throw Error(failure);
      take(index++, result.canvas, aspect);
      if (performance.now() - lastYield > 28) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        lastYield = performance.now();
      }
    }
    if (index !== count) throw Error(failure);
    return range.to - range.from;
  } catch {
    signal.throwIfAborted();
  } finally {
    signal.removeEventListener('abort', cancel);
    input.dispose();
  }
  return native(file, signal, range, count, take);
}

export function videoLength(file: File, signal: AbortSignal) {
  return decode(file, signal);
}

export async function readVideo(file: File, range: Range, signal: AbortSignal, report: Report) {
  const seconds = range.to - range.from;
  if (!Number.isFinite(seconds) || range.from < 0 || seconds <= 0 || seconds > limits.maxSeconds + 0.00001)
    throw Error('Choose a video excerpt up to ' + limits.maxSeconds + ' seconds.');
  const count = clamp(Math.ceil(seconds * 15), 2, limits.maxFrames);
  const canvas = document.createElement('canvas');
  canvas.width = frameWidth;
  canvas.height = frameHeight;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const strip = document.createElement('canvas');
  strip.width = 960;
  strip.height = 336;
  const filmstrip = strip.getContext('2d');
  if (!ctx || !filmstrip) throw Error('This browser cannot read the video frames.');
  let previous: Uint8ClampedArray;
  let material = film(count, seconds);
  let progress = -1;
  let indices: number[];
  try {
    await decode(file, signal, range, count, (i, frame, aspect) => {
      if (i === 0 && previous) {
        material = film(count, seconds);
        previous = undefined;
      }
      const ratio = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
      if (i === 0) {
        const columns = clamp(Math.round(strip.width / (strip.height * ratio)), 2, 6);
        indices = Array.from({ length: columns }, (_, j) => Math.floor((count * (j + 0.5)) / columns));
        const fraction = Math.min(1, (ratio * strip.height * columns) / strip.width);
        strip.dataset.columns = String(columns);
        strip.dataset.content = String(fraction);
        filmstrip.fillStyle = '#151516';
        filmstrip.fillRect(0, 0, strip.width, strip.height);
      }
      ctx.drawImage(frame, 0, 0, frameWidth, frameHeight);
      const pixels = ctx.getImageData(0, 0, frameWidth, frameHeight).data;
      measureFrame(material, i, pixels, previous);
      previous = pixels;
      indices.forEach((at, j) => {
        if (i !== at) return;
        const cell = strip.width / indices.length;
        const w = Math.min(cell, ratio * strip.height),
          h = w / ratio;
        filmstrip.drawImage(frame, j * cell + (cell - w) / 2, (strip.height - h) / 2, w, h);
      });
      const next = Math.floor(((i + 1) / count) * 100);
      if (next !== progress) report((progress = next) / 100);
    });
    signal.throwIfAborted();
    return { material, strip };
  } finally {
    canvas.width = 0;
  }
}
