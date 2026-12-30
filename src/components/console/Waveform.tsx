import { memo, useEffect, useRef } from 'react';
import { peakColumns } from '../../lib/analysis/waveform';
import { paintTiles } from '../../lib/console/paintWindow';
import type { PcmAudio } from '../../lib/dsp/pcm';
import {
  clamp,
  dbToGain,
  warpWindow,
  type Clip,
  type Library,
  type ClipWarp,
  type FadePhase,
} from '../../lib/console/model';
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

// One observer pair per viewport. A dense arrangement can have thousands
// of clips; registering two layout observers per cut makes even unrelated
// control changes expensive while a modal is open.
type CanvasWatch = { draw: (bounds: DOMRectReadOnly) => void; pause: () => void };
type ViewWatch = { size: ResizeObserver; visible: IntersectionObserver; targets: Map<Element, CanvasWatch> };
const views = new Map<Element, ViewWatch>();
function watch(el: HTMLCanvasElement, entry: CanvasWatch) {
  const root = el.closest('.arrange-scroll');
  let view = views.get(root);
  if (!view) {
    const targets = new Map<Element, CanvasWatch>();
    const size = new ResizeObserver((entries) => {
      for (const e of entries) targets.get(e.target)?.draw(e.contentRect);
    });
    const visible = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          const watcher = targets.get(e.target);
          if (!watcher) continue;
          if (e.isIntersecting) size.observe(e.target);
          else {
            size.unobserve(e.target);
            watcher.pause();
          }
        }
      },
      { root, rootMargin: '220px 800px' },
    );
    views.set(root, (view = { targets, size, visible }));
  }
  const { targets, size, visible } = view;
  targets.set(el, entry);
  visible.observe(el);
  return () => {
    visible.unobserve(el);
    size.unobserve(el);
    targets.delete(el);
    if (!targets.size) {
      size.disconnect();
      visible.disconnect();
      views.delete(root);
    }
  };
}

type WaveProps = {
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
};
function drawCanvas(
  el: HTMLCanvasElement,
  content: (ctx: CanvasRenderingContext2D, w: number, h: number, pixel: number) => Generator<void>,
) {
  let job: Draw;
  const draw = (bounds: DOMRectReadOnly) => {
    if (job) jobs.delete(job);
    const pixel = Math.min(devicePixelRatio, 2);
    const w = Math.max(1, Math.round(bounds.width * pixel)),
      h = Math.max(1, Math.round(bounds.height * pixel));
    let work: Generator<void>;
    job = (deadline) => {
      if (!work) {
        el.width = w;
        el.height = h;
        const ctx = el.getContext('2d');
        if (!ctx) return true;
        work = content(ctx, w, h, pixel);
      }
      do {
        if (work.next().done) return true;
      } while (performance.now() < deadline);
      return false;
    };
    queue(job);
  };
  // Release the backing store when a clip leaves the scroll margin.
  const off = watch(el, {
    draw,
    pause() {
      if (job) jobs.delete(job);
      job = undefined;
      if (el.width || el.height) el.width = el.height = 0;
    },
  });
  return () => {
    if (job) jobs.delete(job);
    off();
  };
}
function* drawPeaks(
  ctx: CanvasRenderingContext2D,
  left: number,
  top: number,
  w: number,
  h: number,
  pixel: number,
  color: string,
  audio: PcmAudio,
  start: number,
  stop: number,
  duration: number,
  {
    warp,
    offset,
    gain,
    fadeIn,
    fadeOut,
    fadeInPhase,
    fadeOutPhase,
  }: Omit<WaveProps, 'from' | 'to' | 'audio' | 'scale' | 'duration' | 'color'>,
) {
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
  if (channels > 1) {
    ctx.fillStyle = 'rgba(54,57,74,0.2)';
    for (let c = 1; c < channels; c++) ctx.fillRect(left, top + Math.floor(stride * c), w, 1);
  }
  ctx.fillStyle = color;
  for (;;) {
    const part = columns.next();
    if (part.done === true) return;
    const { channel, x, lows, highs } = part.value;
    const center = stride * (channel + 0.5);
    for (let i = 0; i < lows.length; i++) {
      const time = start + ((x + i) * (stop - start)) / w;
      let k = factor;
      if (time < fadeIn)
        k *= Math.sin((0.5 * Math.PI * (time + (fadeInPhase?.elapsed ?? 0))) / (fadeInPhase?.duration ?? fadeIn));
      if (duration - time < fadeOut)
        k *= Math.sin(
          (0.5 * Math.PI * (duration - time + (fadeOutPhase?.elapsed ?? 0))) / (fadeOutPhase?.duration ?? fadeOut),
        );
      const y0 = Math.max(-half, Math.min(0, lows[i]) * k),
        y1 = Math.min(half, Math.max(0, highs[i]) * k);
      ctx.fillRect(left + x + i, top + center - y1, 1, Math.max(pixel * 0.65, y1 - y0));
    }

    yield;
  }
}

// The canvas covers the visible interval plus an overscan gutter, never
// the width of a highly zoomed timeline. Translating a visible clip
// without changing its source window does not rescan the waveform.
export const Waveform = memo(function Waveform(props: WaveProps) {
  return paintTiles(props.from, props.to, props.duration * props.scale).map(({ left, width }) => (
    <WaveTile key={left} {...props} from={left} to={left + width} />
  ));
});

const WaveTile = memo(function WaveTile({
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
}: WaveProps) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(
    () =>
      drawCanvas(ref.current, (ctx, w, h, pixel) =>
        drawPeaks(ctx, 0, 0, w, h, pixel, color, audio, from / scale, Math.min(duration, to / scale), duration, {
          warp,
          offset,
          gain,
          fadeIn,
          fadeOut,
          fadeInPhase,
          fadeOutPhase,
        }),
      ),
    [audio, warp, offset, duration, from, to, scale, color, gain, fadeIn, fadeOut, fadeInPhase, fadeOutPhase],
  );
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

// Thousands of narrow canvas elements are expensive to composite even
// behind a dialog. Share one viewport-sized bitmap for short cuts. Their
// individual hit targets and focus order stay in the DOM above it.
export type OverviewCut = { clip: Clip; row: number; end: number; framed?: boolean };
type OverviewProps = {
  cuts: OverviewCut[];
  lib: Library;
  scale: number;
  rows: number;
  color: string;
  left: number;
  width: number;
};

function LanePeaks({ cuts, lib, scale, rows, color, left, width }: OverviewProps) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(
    () =>
      drawCanvas(ref.current, function* (ctx, w, h, pixel) {
        const rowHeight = h / rows;
        const pad = Math.round((rows === 1 && h / pixel >= 62 ? 6 : rows === 1 ? 4 : 3) * pixel);
        const height = Math.max(1, Math.round(rowHeight - pad * 2));
        for (const { clip, row, end, framed } of cuts) {
          const audio = lib.get(clip.source)?.buffer;
          if (!audio) continue;
          const x = Math.round((clip.start * scale - left) * pixel);
          const right = Math.round((end * scale - left) * pixel);
          if (x >= w || right + 5 * pixel < 0) continue;
          const y = Math.round(row * rowHeight) + pad;
          const duration = end - clip.start;
          const n = Math.max(1, right - x);
          if (framed) {
            // The foreground hit target still owns the rounded 1px
            // border. Match the standalone waveform's content box.
            const inset = Math.round(pixel);
            const frame = Math.max(n, Math.round(4 * pixel));
            ctx.save();
            ctx.beginPath();
            if (ctx.roundRect) ctx.roundRect(x, y, frame, height, 5 * pixel);
            else ctx.rect(x, y, frame, height);
            ctx.clip();
            ctx.globalAlpha = 1;
            ctx.fillStyle = '#fff';
            ctx.fillRect(x, y, frame, height);
            ctx.globalAlpha = 0.11;
            ctx.fillStyle = color;
            ctx.fillRect(x, y, frame, height);
            ctx.globalAlpha = 1;
            yield* drawPeaks(
              ctx,
              x + inset,
              y + inset,
              n,
              Math.max(1, height - 2 * inset),
              pixel,
              color,
              audio,
              0,
              duration,
              duration,
              clip,
            );
            ctx.restore();
            continue;
          }
          ctx.fillStyle = color;
          ctx.globalAlpha = clip.muted ? 0.05 : 0.12;
          ctx.fillRect(x, y, n, height);
          if (n >= 3 * pixel) {
            ctx.globalAlpha = clip.muted ? 0.15 : 0.45;
            ctx.fillRect(x, y, 1, height);
          }
          ctx.globalAlpha = clip.muted ? 0.47 : 1;
          yield* drawPeaks(ctx, x, y, n, height, pixel, color, audio, 0, duration, duration, clip);
        }
      }),
    [cuts, lib, scale, rows, color, left],
  );
  return <canvas className="clip-overview" aria-hidden="true" ref={ref} width={0} height={0} style={{ left, width }} />;
}

// Moving a selected clip rebuilds the row list. Keep the other cuts
// painted while the pointer is down, unless their row or audio changed.
export const ClipOverview = memo(
  LanePeaks,
  (a, b) =>
    a.lib === b.lib &&
    a.color === b.color &&
    a.scale === b.scale &&
    a.rows === b.rows &&
    a.left === b.left &&
    a.width === b.width &&
    a.cuts.length === b.cuts.length &&
    a.cuts.every((cut, i) => {
      const next = b.cuts[i];
      return cut.clip === next.clip && cut.row === next.row && cut.end === next.end && cut.framed === next.framed;
    }),
);
