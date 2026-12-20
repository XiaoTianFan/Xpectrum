import { memo, useEffect, useRef } from 'react';
import { useAppStore } from '../store';
import { peakColumns } from '../lib/analysis/waveform';
import type { MatchLane, MatchTimeline } from '../lib/processors/matchTimeline';
import { mapTime } from '../lib/processors/warp';
import { seekPlaybackToProgress } from '../lib/useAudioPlayback';

const Lane = memo(function Lane({
  lane,
  duration,
  color,
  label,
}: {
  lane: MatchLane;
  duration: number;
  color: string;
  label: string;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const el = canvas.current;
    const ctx = el.getContext('2d');
    const { audio, start, end, offset, highlights } = lane;
    let frame: number;
    function draw() {
      cancelAnimationFrame(frame);
      const scale = Math.min(2, devicePixelRatio);
      const w = (el.width = Math.round(el.clientWidth * scale)),
        h = (el.height = Math.round(el.clientHeight * scale));
      if (!w || !h) return;
      const x = (t: number) => (w * t) / duration;
      const left = Math.round(x(start)),
        width = Math.max(1, Math.round(x(end)) - left);
      ctx.fillStyle = '#f0efeb';
      ctx.fillRect(left, 0, width, h);
      ctx.fillStyle = '#c8ddff';
      for (const span of highlights) ctx.fillRect(x(span.start), 0, x(span.end - span.start), h);
      ctx.fillStyle = '#aea9a0';
      ctx.fillRect(left, h / 2, width, 1);
      const peaks = new Float32Array(width);
      const columns = peakColumns(
        audio,
        { startX: 0, endX: 1 },
        width,
        offset.map ? (v) => mapTime(offset.map, v * (end - start), true) / audio.duration : undefined,
      );
      function paint() {
        const now = performance.now();
        for (;;) {
          const part = columns.next();
          if (part.done === true) break;
          const { x, lows, highs } = part.value;
          for (let i = 0; i < lows.length; i++) peaks[x + i] = Math.max(peaks[x + i], -lows[i], highs[i]);
          if (performance.now() - now > 5) {
            frame = requestAnimationFrame(paint);
            return;
          }
        }
        const gain =
          (h - 6 * scale) /
          Math.max(
            0.001,
            peaks.reduce((a, b) => Math.max(a, b)),
          );
        ctx.fillStyle = color;
        for (let i = 0; i < width; i++) {
          const size = peaks[i] * gain;
          ctx.fillRect(left + i, (h - size) / 2, 1, size);
        }
        ctx.fillStyle = '#b53f08';
        // Preserve all positions in the edit, coalescing only markers that
        // collide at this overview's resolution.
        let prev = -Infinity;
        for (const pin of lane.pins) {
          const px = x(pin);
          if (px - prev < 3 * scale) continue;
          prev = px;
          ctx.beginPath();
          ctx.moveTo(px - 2.7 * scale, 0);
          ctx.lineTo(px + 2.7 * scale, 0);
          ctx.lineTo(px, 5 * scale);
          ctx.fill();
          ctx.fillRect(px, 0, scale, 8 * scale);
        }
      }
      frame = requestAnimationFrame(paint);
    }
    const observer = new ResizeObserver(draw);
    observer.observe(el);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [lane, duration, color]);
  return (
    <canvas
      ref={canvas}
      aria-label={
        label + ' waveform · ' + lane.highlights.length + ' matched passages · ' + lane.pins.length + ' stretch pins'
      }
    />
  );
});

export function MatchWaveforms({ timeline }: { timeline: MatchTimeline }) {
  const { lanes, duration } = timeline;
  const files = useAppStore((s) => s.recordings);
  const active = useAppStore((s) => s.activeRecording);
  const cursor = useRef<HTMLDivElement>(null);
  const seek = useRef<HTMLInputElement>(null);
  const focus = lanes.find((l) => l.id === active);
  useEffect(() => {
    if (!focus) return;
    const line = cursor.current,
      input = seek.current;
    const tick = () => {
      const time = (focus.audio.duration * useAppStore.getState().playheadProgress) / 100;
      const at = focus.start + mapTime(focus.offset.map, time);
      input.value = String(at);
      line.style.left = (100 * at) / duration + '%';
    };
    tick();
    return useAppStore.subscribe(tick);
  }, [focus, duration]);
  return (
    <figure className="match-waveforms">
      <figcaption>
        <span>Matched passages</span>
        {lanes.some((l) => l.pins.length > 0) && <span>Stretch pins</span>}
        <strong>{duration.toFixed(2)} s</strong>
      </figcaption>
      <div className="match-lanes">
        {lanes.map((lane) => {
          const file = files.find((f) => f.id === lane.id);
          return (
            <div key={lane.id}>
              <b style={{ color: file.color }}>{file.label}</b>
              <Lane lane={lane} duration={duration} color={file.color} label={file.label} />
            </div>
          );
        })}
        {focus && <div className="match-cursor" ref={cursor} />}
        {focus && (
          <input
            type="range"
            aria-label="Seek aligned waveforms"
            min={0}
            max={duration}
            step="any"
            ref={seek}
            onInput={(e) => {
              const t = mapTime(focus.offset.map, e.currentTarget.valueAsNumber - focus.start, true);
              void seekPlaybackToProgress((100 * t) / focus.audio.duration);
            }}
          />
        )}
      </div>
    </figure>
  );
}
