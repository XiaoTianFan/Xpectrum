import { editorDuration } from './processors/mixing';
import { playbackMap } from './processors/alignedPlayback';
import { mapTime, segment } from './processors/warp';
import type { VideoSource } from './importAudio';
import { useAppStore, type AudioHistoryState, type SelectionArea } from '../store';
import { auditionSpans } from './dsp/playbackLoop';
import type { Audition } from './dsp/audition';

// A native decoder can enter its ended state before the next audio tick.
// Use the source clock directly for loops reaching the end of the movie.
export function loopsToVideoEnd(
  source: VideoSource, audio: AudioHistoryState | undefined, loop: SelectionArea[] | null,
  mode: Audition | null = null, previewGainEdges = false,
) {
  if (!loop || !audio || source.jpeg) return false;
  const end = auditionSpans(loop, audio.audioBuffer.length, mode, true, previewGainEdges).at(-1)?.end ?? audio.audioBuffer.length;
  const duration = source.videoEnd ?? audio.duration + source.offset;
  return mapTime(audio.timeMap,end / audio.sampleRate,true) + source.offset >= duration - .15;
}

// Playback is always driven by the audio worklet, including when the editor
// isn't mounted. Avoid routing video ticks back through React or into audio.
export function followCursor(update: (seconds: number, moving: boolean, jump: boolean, speed: number) => void) {
  let last = -1;
  let running = false;
  const refresh = (wake = false) => {
    const state = useAppStore.getState();
    const file = state.audioHistory[state.currentHistoryIndex];
    if (!file) return;
    const cursor = editorDuration(state) * state.playheadProgress / 100;
    const time = mapTime(file.timeMap,cursor,true);
    const preview = playbackMap(state);
    let speed=Number(state.speed);
    for (const map of [file.timeMap,preview]) if (map) {
      const k=map===preview ? segment(map,cursor) : segment(map,cursor,true);
      speed*=(map[k+1].x-map[k].x)/(map[k+1].y-map[k].y);
    }
    const moving = state.isPlaying && !document.hidden;
    const delta = time - last;
    const jump = wake || (moving && !running) || delta < 0 || delta > 0.065 * speed;
    // Wait for the first actual samples when Play needs to unlock a device.
    if (moving && !running && !delta && !wake) return;
    last = time;
    running = moving;
    update(time, moving, jump, speed);
  };
  const unsubscribe = useAppStore.subscribe((state, previous) => {
    if (state.speed !== previous.speed || state.monitor !== previous.monitor || playbackMap(state) !== playbackMap(previous) || state.currentHistoryIndex!==previous.currentHistoryIndex) refresh(true);
    else if (state.playheadProgress !== previous.playheadProgress || state.isPlaying !== previous.isPlaying) refresh();
  });
  const visibility = () => refresh(true);
  document.addEventListener('visibilitychange', visibility);
  refresh(true);
  return () => {
    unsubscribe();
    document.removeEventListener('visibilitychange', visibility);
  };
}

export function mediaTime(seconds: number, offset: number, duration: number) {
  const last = Number.isFinite(duration) ? Math.max(0, duration - .001) : Infinity;
  return Math.max(0, Math.min(last, seconds + offset));
}

// Let the browser use its native video decoder at normal speed. Hard seek
// for cuts, wraps, scrubbing and pause, but don't seek on every audio block.
export function followNativeVideo(
  video: HTMLVideoElement, source: VideoSource,
  ready: (ratio: number) => void, fallback: () => void,
  follow = followCursor,
) {
  let disposed = false;
  let stepping = false;
  let starting = false;
  let playing = false;
  let time = 0;
  let rate = 1;
  let pendingJump = true;
  let watchdog: number;
  let lastSeek = -1;
  // WebKit can unmute a newly mounted <video> on its first play() after
  // a user gesture. The audio worklet must remain the only audible source,
  // even for alternate tracks, gain edits or a muted transport.
  const silence = () => {
    if (!video.muted) video.muted = true;
    // iOS can ignore programmatic volume changes. Disable the original
    // soundtrack as well wherever the browser exposes its track list.
    try { if (video.volume !== 0) video.volume = 0; } catch { /* Device volume only. */ }
    const { audioTracks } = video as HTMLVideoElement & { audioTracks?: ArrayLike<{ enabled: boolean }> };
    for (let i = 0; i < (audioTracks?.length ?? 0); i++) {
      if (audioTracks[i].enabled) audioTracks[i].enabled = false;
    }
  };
  video.defaultMuted = true;
  video.playsInline = true;
  silence();
  const url = URL.createObjectURL(source.file);
  const sync = () => {
    if (disposed || video.readyState < 1) return;
    if (video.playbackRate !== rate && !stepping) {
      try { video.playbackRate = rate; } catch { stepping = true; }
    }
    const duration = Math.min(source.videoEnd ?? Infinity, video.duration || Infinity);
    const target = mediaTime(time, source.offset, duration);
    const run = playing && !stepping && time + source.offset >= 0 && target + .001 < duration;
    if (!run && !video.paused) video.pause();
    const error = target - video.currentTime;
    // Native-only fallback. After end-of-stream WebKit may acknowledge a
    // seek and advance currentTime without ever presenting another frame.
    // Reopen just the muted blob on a backward cut out of the final frames.
    if (run && pendingJump && error < -.25 && video.currentTime >= duration - .25 * Math.max(1, rate)) {
      video.pause();
      lastSeek = -1;
      clearTimeout(timer);
      timer = window.setTimeout(unavailable, 8000);
      video.load();
      return;
    }
    // Collapse seeks if decoding a key frame takes longer than an audio tick.
    if (video.seeking) return;
    // Some decoders quantize a seek to a frame. Do not seek back to
    // the same unreachable timestamp on each subsequent seeked event.
    if (Math.abs(error) > (!run || pendingJump ? .001 : .065 * Math.max(1, rate)) && target !== lastSeek) {
      lastSeek = target;
      video.currentTime = target;
    } else if (run && Math.abs(error) < .065) {
      lastSeek = -1;
    }
    pendingJump = false;
    if (run && video.paused && !starting) {
      starting = true;
      silence();
      const started = video.play();
      silence();
      started.catch(error => {
        if (disposed || error.name === 'AbortError') return;
        // Safari may require a gesture for a second media element. The
        // audio clock can still present individual muted frames via seek.
        stepping = true;
        sync();
      }).finally(() => { starting = false; });
    }
  };
  // On a busy device a seek can complete between two batches of audio
  // ticks. Let the next tick check running drift against a fresh target.
  // Always flush subsequent cuts and paused scrubs immediately.
  const seeked = () => {
    if (pendingJump || !playing || stepping || video.paused) sync();
  };
  const onPlaying = () => {
    silence();
    // A long seek can complete play() after an intervening Pause.
    if (!playing || stepping) sync();
  };
  const unavailable = () => { if (!disposed) fallback(); };
  const loaded = () => {
    if (!video.videoWidth || !video.videoHeight) return unavailable();
    clearTimeout(timer);
    ready(video.videoWidth / video.videoHeight);
    sync();
  };
  let timer = window.setTimeout(unavailable, 8000);
  video.addEventListener('loadedmetadata', silence);
  video.addEventListener('volumechange', silence);
  video.addEventListener('playing', onPlaying);
  video.addEventListener('error', unavailable);
  video.addEventListener('loadeddata', loaded);
  video.addEventListener('seeked', seeked);
  video.src = url;
  const stop = follow((seconds, moving, jump, speed) => {
    rate = speed;
    pendingJump ||= jump || moving !== playing;
    if (moving !== playing) lastSeek = -1;
    playing = moving;
    time = seconds;
    sync();
    // A suspended audio device must not leave the picture running by itself.
    clearTimeout(watchdog);
    if (moving) watchdog = window.setTimeout(() => {
      playing = false;
      lastSeek = -1;
      sync();
    }, 250);
  });
  return () => {
    if (disposed) return;
    disposed = true;
    stop();
    clearTimeout(watchdog);
    clearTimeout(timer);
    video.removeEventListener('loadedmetadata', silence);
    video.removeEventListener('volumechange', silence);
    video.removeEventListener('playing', onPlaying);
    video.removeEventListener('error', unavailable);
    video.removeEventListener('loadeddata', loaded);
    video.removeEventListener('seeked', seeked);
    video.pause();
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  };
}

// Motion JPEG in AVI needs no video codec. The AVI reader has already
// indexed the file, so seek directly to a JPEG without loading the movie.
export function followMotionJpeg(
  canvas: HTMLCanvasElement, source: VideoSource,
  ready: (ratio: number) => void, unavailable: () => void,
  follow = followCursor,
) {
  const { frames, rate } = source.jpeg!;
  const ctx = canvas.getContext('2d', { alpha: false });
  let target = 0, drawn = -1;
  let busy = false, disposed = false;
  const draw = async () => {
    if (busy) return;
    busy = true;
    try {
      while (!disposed && drawn !== target) {
        const frame = target;
        const image = await createImageBitmap(source.file.slice(frames[frame], frames[frame + 1], 'image/jpeg'));
        try {
          if (disposed) return;
          if (drawn < 0) {
            const scale = Math.min(1, 1280 / Math.max(image.width, image.height));
            canvas.width = Math.max(1, Math.round(image.width * scale));
            canvas.height = Math.max(1, Math.round(image.height * scale));
            ready(image.width / image.height);
          }
          ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
          drawn = frame;
        } finally {
          image.close();
        }
      }
    } catch {
      if (!disposed) {
        disposed = true;
        unavailable();
      }
    } finally {
      busy = false;
    }
  };
  const stop = follow(seconds => {
    target = Math.max(0, Math.min(frames.length - 2, Math.floor((seconds + source.offset) * rate) * 2));
    if (!document.hidden && !disposed) void draw();
  });
  return () => {
    disposed = true;
    stop();
  };
}
