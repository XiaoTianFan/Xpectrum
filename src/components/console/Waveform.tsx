import { memo, useEffect, useRef } from 'react';
import { peakColumns } from '../../lib/analysis/waveform';
import type { PcmAudio } from '../../lib/dsp/pcm';
import { clamp, dbToGain } from '../../lib/console/model';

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
  offset,
  duration,
  from,
  to,
  scale,
  color,
  gain,
  fadeIn,
  fadeOut,
}: {
  audio: PcmAudio;
  offset: number;
  duration: number;
  from: number;
  to: number;
  scale: number;
  color: string;
  gain: number;
  fadeIn: number;
  fadeOut: number;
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
      const view = {
        startX: clamp((offset + start) / audio.duration, 0, 1),
        endX: clamp((offset + stop) / audio.duration, 0, 1),
      };
      const columns = peakColumns(audio, view, w);
      const factor = dbToGain(gain) * h * 0.49;
      let ctx: CanvasRenderingContext2D;
      job = (deadline) => {
        if (!ctx) {
          el.width = w;
          el.height = h;
          ctx = el.getContext('2d');
          if (!ctx) return true;
          ctx.fillStyle = color;
        }
        for (;;) {
          const part = columns.next();
          if (part.done === true) return true;
          const { x, lows, highs } = part.value;
          for (let i = 0; i < lows.length; i++) {
            const time = start + ((x + i) * (stop - start)) / w;
            let k = factor;
            if (time < fadeIn) k *= Math.sin((0.5 * Math.PI * time) / fadeIn);
            if (duration - time < fadeOut) k *= Math.sin((0.5 * Math.PI * (duration - time)) / fadeOut);
            const y0 = Math.min(0, lows[i]) * k,
              y1 = Math.max(0, highs[i]) * k;
            ctx.fillRect(x + i, h / 2 - y1, 1, Math.max(pixel * 0.65, y1 - y0));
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
  }, [audio, offset, duration, from, to, scale, color, gain, fadeIn, fadeOut]);
  return <canvas ref={ref} width={0} height={0} style={{ left: from, width: to - from }} />;
});
