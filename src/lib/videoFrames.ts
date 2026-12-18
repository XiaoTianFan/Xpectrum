import { CanvasSink } from 'mediabunny';
import { openVideoInput } from './videoAudio';
import { followCursor } from './videoSync';
import type { VideoSource } from './importAudio';

// Some browsers support the codec but cannot play its container directly.
// Keep one pending cursor target while decoding and discard stale seek results.
export async function followVideoFrames(
  canvas: HTMLCanvasElement, source: VideoSource, signal: AbortSignal,
  ready: (ratio: number) => void, unavailable: () => void,
) {
  const head = new DataView(await source.file.slice(0, 65536).arrayBuffer());
  signal.throwIfAborted();
  const input = openVideoInput(source.file, head);
  let stop: () => void;
  let frames: ReturnType<CanvasSink['canvases']> | undefined;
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
    const ctx = canvas.getContext('2d', { alpha: false });
    const sink = new CanvasSink(track, { width: canvas.width, height: canvas.height, fit: 'contain', poolSize: 2 });
    signal.throwIfAborted();
    let target = 0, current = -Infinity, end = -Infinity;
    let revision = 0;
    let busy = false;
    let shown = false;
    const render = async () => {
      if (busy) return;
      busy = true;
      try {
        while (!signal.aborted && (target < current - .0001 || target >= end)) {
          const request = target;
          const version = revision;
          const restart = !frames || request < current - .0001 || request > end + .25;
          if (restart) {
            await frames?.return(undefined);
            if (signal.aborted) break;
            frames = sink.canvases(request);
          }
          const next = await frames.next();
          if (signal.aborted) break;
          if (version !== revision) {
            // A loop, track seek or scrub overtook the pending key frame.
            current = end = -Infinity;
            continue;
          }
          if (next.done || !next.value) {
            if (!shown) throw new Error('No frames');
            end = Infinity;
            break;
          }
          const { timestamp, duration, canvas: image } = next.value;
          current = Math.min(timestamp, request); // variable frame rate gap
          end = timestamp + Math.max(.001, duration);
          // Keep the last picture visible if sound continues past the video.
          if (restart && end <= request) end = Infinity;
          if (target >= end && !restart) continue;
          ctx.drawImage(image, 0, 0);
          if (!shown) ready(width / height);
          shown = true;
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
    stop = followCursor((seconds, _, jump) => {
      if (jump) revision++;
      const last = (source.videoEnd ?? Infinity) - source.offset - .001;
      target = Math.max(first, Math.min(last, seconds) + source.audioStart);
      if (!document.hidden) void render();
    });
  } catch (error) {
    if (!signal.aborted) close();
    throw error;
  }
}
