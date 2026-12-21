import { memo, useEffect, useRef } from 'react';
import { peakColumns } from '../../lib/analysis/waveform';
import type { PcmAudio } from '../../lib/dsp/pcm';
import { clamp, dbToGain } from '../../lib/console/model';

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
    const ctx = el.getContext('2d');
    let frame = 0;
    const draw = () => {
      cancelAnimationFrame(frame);
      const pixel = Math.min(devicePixelRatio, 2);
      const w = (el.width = Math.max(1, Math.round(el.clientWidth * pixel))),
        h = (el.height = Math.max(1, Math.round(el.clientHeight * pixel)));
      const start = from / scale,
        stop = Math.min(duration, to / scale);
      if (stop <= start || !audio.length) return;
      const view = {
        startX: clamp((offset + start) / audio.duration, 0, 1),
        endX: clamp((offset + stop) / audio.duration, 0, 1),
      };
      const columns = peakColumns(audio, view, w);
      const factor = dbToGain(gain) * h * 0.49;
      ctx.fillStyle = color;
      let pass = 0;
      function plot() {
        const now = performance.now();
        for (;;) {
          const part = columns.next();
          if (part.done === true) return;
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
          if ((++pass & 3) === 0 && performance.now() - now > 3) {
            frame = requestAnimationFrame(plot);
            return;
          }
        }
      }
      plot();
    };
    const observer = new ResizeObserver(draw);
    observer.observe(el);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [audio, offset, duration, from, to, scale, color, gain, fadeIn, fadeOut]);
  return <canvas ref={ref} style={{ left: from, width: to - from }} />;
});
