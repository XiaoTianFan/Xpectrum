import { VideoSampleSink } from 'mediabunny';
import { openVideoInput } from './videoAudio';
import { followCursor } from './videoSync';
import type { VideoSource } from './importAudio';
import { useAppStore } from '../store';

// A backward cut can take several ticks to decode from the previous keyframe.
// Keep small snapshots for the first few audio ticks after each loop cut.
// Never hold a decoder surface. Eight 384px thumbnails cost at most 4.5 MiB.
function loopPreview(ctx: CanvasRenderingContext2D, looping: () => boolean) {
  const { canvas } = ctx;
  const scale = Math.min(1, 384 / Math.max(canvas.width, canvas.height));
  const cache: { time: number; image: HTMLCanvasElement }[] = [];
  let entry = -Infinity, spacing = .05;
  return {
    jump(time: number, speed: number) {
      entry = looping() ? time : -Infinity;
      spacing = .05 * Math.max(1, speed);
    },
    remember(time: number) {
      if (time < entry - spacing || time > entry + 7 * spacing ||
          cache.some(c => Math.abs(c.time - time) < spacing)) return;
      let image: HTMLCanvasElement;
      if (cache.length === 8) image = cache.shift()!.image;
      else {
        image = document.createElement('canvas');
        image.width = Math.max(1, Math.round(canvas.width * scale));
        image.height = Math.max(1, Math.round(canvas.height * scale));
      }
      image.getContext('2d').drawImage(canvas, 0, 0, image.width, image.height);
      cache.push({ time, image });
    },
    draw(time: number) {
      if (time < entry || time > entry + 7 * spacing) return;
      let best = spacing * 1.5;
      let frame: HTMLCanvasElement | undefined;
      for (const { image, time: at } of cache) {
        const distance = Math.abs(at - time);
        if (distance < best) { best = distance; frame = image; }
      }
      if (frame) ctx.drawImage(frame, 0, 0, canvas.width, canvas.height);
    },
  };
}

// Drive frames directly for end-of-stream loops and containers that the
// browser cannot play natively.
// Keep one pending cursor target while decoding and discard stale seek results.
export async function followVideoFrames(
  canvas: HTMLCanvasElement, source: VideoSource, signal: AbortSignal,
  ready: (ratio: number) => void, unavailable: () => void,
  follow = followCursor, looping = () => useAppStore.getState().isLooping,
) {
  const head = new DataView(await source.file.slice(0, 65536).arrayBuffer());
  signal.throwIfAborted();
  const input = openVideoInput(source.file, head);
  let stop: () => void;
  let frames: ReturnType<VideoSampleSink['samples']> | undefined;
  const close = () => {
    signal.removeEventListener('abort', close);
    stop?.();
    void frames?.return(undefined).catch(() => {});
    input.dispose();
  };
  signal.addEventListener('abort', close, { once: true });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track || !await track.canDecode()) throw new Error('Unsupported video');
    const [width, height, first] = await Promise.all([
      track.getDisplayWidth(), track.getDisplayHeight(), track.getFirstTimestamp(),
    ]);
    if (!(width > 0 && height > 0)) throw new Error('Missing video dimensions');
    const scale = Math.min(1, 1280 / Math.max(width, height));
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const ctx = canvas.getContext('2d');
    const sink = new VideoSampleSink(track);
    const preview = loopPreview(ctx, looping);
    signal.throwIfAborted();
    let target = 0, current = -Infinity, end = -Infinity;
    let revision = 0, decodedRevision = -1;
    let busy = false;
    let shown = false;
    const render = async () => {
      if (busy) return;
      busy = true;
      try {
        while (!signal.aborted && (target < current - .0001 || target >= end)) {
          const request = target;
          const version = revision;
          // Under load, dropping a few stale samples is faster than seeking
          // back to a keyframe again. Scrubs and cuts still seek immediately.
          const ahead = decodedRevision === version ? 1.5 : .25;
          const restart = !frames || request < current - .0001 || request > end + ahead;
          if (restart) {
            await frames?.return(undefined);
            if (signal.aborted) break;
            frames = sink.samples(request);
          }
          const next = await frames.next();
          const sample = next.done ? null : next.value;
          try {
            if (signal.aborted) break;
            if (version !== revision) {
              // A loop, track seek or scrub overtook the pending key frame.
              current = end = -Infinity;
              continue;
            }
            if (!sample) {
              if (!shown) throw new Error('No frames');
              end = Infinity;
              break;
            }
            decodedRevision = version;
            current = Math.min(sample.timestamp, request);
            end = sample.timestamp + Math.max(.001, sample.duration);
            // The first sample can precede the request in a variable-frame-
            // rate gap. Only a completed iterator marks the end of the movie.
            if (restart && end <= request) end = request + .001;
            // At 2× or high frame rates, skip expired frames before doing any
            // color conversion or scaling. Draw once into the visible canvas.
            if (shown && target >= end) continue;
            sample.drawWithFit(ctx, { fit: 'contain' });
            preview.remember(sample.timestamp);
            if (!shown) ready(width / height);
            shown = true;
          } finally {
            if (sample) sample.close();
          }
        }
      } catch {
        if (!signal.aborted) {
          close();
          unavailable();
        }
      } finally {
        busy = false;
      }
    };
    stop = follow((seconds, moving, jump, speed) => {
      if (jump) revision++;
      const last = (source.videoEnd ?? Infinity) - source.offset - .001;
      target = Math.max(first, Math.min(last, seconds) + source.audioStart);
      if (jump) preview.jump(target, speed);
      if (moving && (jump || busy) && (target < current - .0001 || target >= end)) preview.draw(target);
      if (!document.hidden) void render();
    });
  } catch (error) {
    if (!signal.aborted) close();
    throw error;
  }
}
