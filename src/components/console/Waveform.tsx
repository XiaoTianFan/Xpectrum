import { memo, useEffect, useRef } from 'react';
import { peakColumns } from '../../lib/analysis/waveform';
import type { PcmAudio } from '../../lib/dsp/pcm';
import { clamp, dbToGain, warpWindow, type ClipWarp, type FadePhase } from '../../lib/console/model';
import { makeWarp, mapTime } from '../../lib/processors/warp';

// A frame budget for the entire timeline, including simultaneous resizes
// and zooms. A per-clip budget multiplies a 3 ms task by the track count.
type Draw = (deadline: number) => boolean;
const jobs = new Set<Draw>();
let pending = 0;
function paint() {
  pending = 0;
  const deadline = performance.now() + 4;
  for (const draw of jobs) {
    if (draw(deadline)) jobs.delete(draw);
    if (performance.now() >= deadline) break;
  }
  if (jobs.size) pending = requestAnimationFrame(paint);
}
function queue(draw: Draw) {
  jobs.add(draw);
  if (!pending) pending = requestAnimationFrame(paint);
}

// The canvas covers the visible interval plus an overscan gutter, never
// the width of a highly zoomed timeline. Translating a visible clip
// without changing its source window does not rescan the waveform.
export const Waveform = memo(function Waveform({
  audio,
  warp,
  offset,
  duration,
  from,
  to,
  scale,
  color,
  gain,
  fadeIn,
  fadeOut,
  fadeInPhase,
  fadeOutPhase,
}: {
  audio: PcmAudio;
  warp?: ClipWarp;
  offset: number;
  duration: number;
  from: number;
  to: number;
  scale: number;
  color: string;
  gain: number;
  fadeIn: number;
  fadeOut: number;
  fadeInPhase?: FadePhase;
  fadeOutPhase?: FadePhase;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let job: Draw;
    const draw = ([{ contentRect: bounds }]: ResizeObserverEntry[]) => {
      if (job) jobs.delete(job);
      const pixel = Math.min(devicePixelRatio, 2);
      const w = Math.max(1, Math.round(bounds.width * pixel)),
        h = Math.max(1, Math.round(bounds.height * pixel));
      const start = from / scale,
        stop = Math.min(duration, to / scale);
      if (stop <= start || !audio.length) return;
      const slice = warp && warpWindow(warp, audio);
      if (slice && !slice.count) return;
      const timeline = slice ? slice.output / slice.rate : audio.duration;
      const map = slice && makeWarp(warp, { start: 0, end: slice.count }, slice.rate, slice.count);
      const view = {
        startX: clamp((offset + start) / timeline, 0, 1),
        endX: clamp((offset + stop) / timeline, 0, 1),
      };
      const columns = peakColumns(
        audio,
        view,
        w,
        slice
          ? (x) => clamp((slice.start + mapTime(map, x * timeline, true) * slice.rate) / audio.length, 0, 1)
          : undefined,
      );
      // peakColumns already visits each plane. Give each its own zero line
      // and bound overs to that band, including float sources above 0 dBFS.
      const channels = audio.numberOfChannels;
      const stride = h / channels;
      const half = Math.max(0.5, (stride - (channels > 1 ? pixel * 2 : 0)) / 2);
      const factor = dbToGain(gain) * half * 0.98;
      let ctx: CanvasRenderingContext2D;
      job = (deadline) => {
        if (!ctx) {
          el.width = w;
          el.height = h;
          ctx = el.getContext('2d');
          if (!ctx) return true;
          if (channels > 1) {
            ctx.fillStyle = 'rgba(54,57,74,0.2)';
            for (let c = 1; c < channels; c++) ctx.fillRect(0, Math.floor(stride * c), w, 1);
          }
          ctx.fillStyle = color;
        }
        for (;;) {
          const part = columns.next();
          if (part.done === true) return true;
          const { channel, x, lows, highs } = part.value;
          const center = stride * (channel + 0.5);
          for (let i = 0; i < lows.length; i++) {
            const time = start + ((x + i) * (stop - start)) / w;
            let k = factor;
            if (time < fadeIn)
              k *= Math.sin((0.5 * Math.PI * (time + (fadeInPhase?.elapsed ?? 0))) / (fadeInPhase?.duration ?? fadeIn));
            if (duration - time < fadeOut)
              k *= Math.sin(
                (0.5 * Math.PI * (duration - time + (fadeOutPhase?.elapsed ?? 0))) /
                  (fadeOutPhase?.duration ?? fadeOut),
              );
            const y0 = Math.max(-half, Math.min(0, lows[i]) * k),
              y1 = Math.min(half, Math.max(0, highs[i]) * k);
            ctx.fillRect(x + i, center - y1, 1, Math.max(pixel * 0.65, y1 - y0));
          }
          if (performance.now() >= deadline) return false;
        }
      };
      queue(job);
    };
    const size = new ResizeObserver(draw);
    // Don't index PCM or retain a full bitmap for every offscreen take.
    // Keep a few extra lanes on either side to absorb short scrolls.
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) size.observe(el);
        else {
          size.disconnect();
          if (job) jobs.delete(job);
          job = undefined;
          el.width = el.height = 0;
        }
      },
      { root: el.closest('.arrange-scroll'), rootMargin: '220px 400px' },
    );
    observer.observe(el);
    return () => {
      if (job) jobs.delete(job);
      size.disconnect();
      observer.disconnect();
    };
  }, [audio, warp, offset, duration, from, to, scale, color, gain, fadeIn, fadeOut, fadeInPhase, fadeOutPhase]);
  return (
    <canvas
      ref={ref}
      data-channels={audio.numberOfChannels}
      aria-label={audio.numberOfChannels === 2 ? 'Stereo waveform · left above right' : 'Waveform'}
      width={0}
      height={0}
      style={{ left: from, width: to - from }}
    />
  );
});
