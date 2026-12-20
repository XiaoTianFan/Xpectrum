import type { SpectrogramTimeView } from '../../store';
import { peakEdits, waveformY } from '../../lib/analysis/levelOverlay';
import type { PcmAudio } from '../../lib/dsp/pcm';
import type { Rendered } from '../../lib/processors/model';

export function drawPeakEdits(
  ctx: CanvasRenderingContext2D,
  source: PcmAudio,
  result: Rendered,
  view: SpectrogramTimeView,
  dpr: number,
  range: number,
) {
  if (result.buffer.length !== source.length || result.buffer.numberOfChannels !== source.numberOfChannels) return;
  const { width, height } = ctx.canvas;
  const pane = height / source.numberOfChannels;
  const restore = result.effect.kind === 'declip';
  const fill = restore ? '#00c7a6' : '#ee235a';
  const edge = restore ? '#004f48' : '#93012b';
  const y = (channel: number, value: number) => (channel + waveformY(value, range)) * pane;
  const start = source.length * view.startX;
  const step = (source.length * (view.endX - view.startX)) / width;

  // At sample zoom follow the same line segments as the waveform. Fill
  // the area between the two curves, including each shoulder of a repair.
  if (step <= 2) {
    const first = Math.max(0, Math.floor(start) - 1);
    const count = Math.min(source.length - first, Math.ceil(step * width) + 4);
    ctx.fillStyle = fill;
    ctx.strokeStyle = edge;
    ctx.lineWidth = 1.5 * dpr;
    for (let c = 0; c < source.numberOfChannels; c++) {
      const a = source.read(c, first, count);
      const b = result.buffer.read(c, first, count);
      const outer = restore ? b : a,
        inner = restore ? a : b;
      // One polygon per changed run avoids seams between adjacent samples.
      for (let i = 0; i < count; ) {
        if (outer[i] === inner[i]) {
          i++;
          continue;
        }
        const left = Math.max(0, i - 1);
        while (i < count && outer[i] !== inner[i]) i++;
        const right = Math.min(count - 1, i);
        ctx.beginPath();
        for (let j = left; j <= right; j++) ctx.lineTo((first + j - start) / step, y(c, outer[j]));
        ctx.stroke();
        for (let j = right; j >= left; j--) ctx.lineTo((first + j - start) / step, y(c, inner[j]));
        ctx.fill();
      }
    }
    return;
  }

  const cap = (x: number, c: number, base: number, tip: number) => {
    if (!tip) return;
    const from = y(c, base);
    const end = y(c, tip);
    // Keep even a subpixel repair visible, anchored to the dry plateau.
    const depth = Math.max(Math.min(2.5 * dpr, pane * 0.03), Math.abs(end - from));
    const top = tip > 0 ? from - depth : from;
    const keyline = Math.min(depth / 3, dpr);
    const w = Math.max(1, Math.ceil(dpr));
    ctx.fillStyle = fill;
    ctx.fillRect(x, top, w, depth);
    ctx.fillStyle = edge;
    ctx.fillRect(x, tip > 0 ? top : top + depth - keyline, w, keyline);
  };

  const columns = peakEdits(source, result.buffer, restore, view, width);
  let frame = 0;
  const draw = () => {
    const deadline = performance.now() + 4;
    for (;;) {
      const next = columns.next();
      if (next.done === true) return;
      const { x, channel, high, highBase, low, lowBase } = next.value;
      cap(x, channel, highBase, high);
      cap(x, channel, lowBase, low);
      if (performance.now() >= deadline) {
        frame = requestAnimationFrame(draw);
        return;
      }
    }
  };
  draw();
  return () => cancelAnimationFrame(frame);
}
