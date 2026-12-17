import { useEffect, useRef } from 'react';
import { MeterId, meters, SPECTRUM_BINS, MIN_HZ, maxHz } from '../../lib/metering/catalog';
import type { Readings } from '../../lib/metering/analyzer';
import type { MeterEngine } from '../../lib/metering/engine';
import { historyScale, makePlot, type Waterfall } from './charts';
import { balanceText } from './instruments';

interface CanvasProps {
  id: MeterId;
  engine: MeterEngine;
  waterfall?: Waterfall;
  rate: number;
  mono: boolean;
}

const format = (n: number, unit = '') => Number.isFinite(n) ?
  (Math.abs(n) < 0.05 ? 0 : n).toFixed(1) + unit : n === undefined ? 'pending' : 'silence';

function describe(id: MeterId, f: Readings | null) {
  if (!f) return 'Waiting for audio';
  if (id === 'levels' || id === 'vu') {
    const show = (data: Readings['left']) => id === 'vu' ? format(data.vu, ' VU') :
      format(data.peak, ' dBFS peak') + ', ' + format(data.rms, ' dBFS RMS');
    if (f.left) return f.right ? 'Left ' + show(f.left) + ', right ' + show(f.right) : 'Mono ' + show(f.left);
  }
  if (f.loudness && (id === 'history' || id === 'loudness')) {
    return 'Integrated ' + format(f.loudness.integrated, ' LUFS') + ', momentary ' +
      format(f.loudness.momentary, ' LUFS') + ', short-term ' + format(f.loudness.shortTerm, ' LUFS');
  }
  if (id === 'correlation') return f.correlation?.toFixed(2) ?? 'No signal';
  if (id === 'balance') return f.balance === undefined ? 'No signal' : balanceText(f.balance);
  if (id === 'truePeak' && f.truePeak) {
    const { left, right } = f.truePeak;
    return 'Maximum ' + (right ? 'left ' + format(left.hold, ' dBTP') + ', right ' +
      format(right.hold, ' dBTP') : format(left.hold, ' dBTP'));
  }
  if (id === 'dynamics' && f.dynamics) {
    return 'Loudness range ' + format(f.dynamics.range, ' LU') + ', crest factor ' +
      format(f.dynamics.crest, ' dB') + ', peak to loudness ' + format(f.dynamics.plr, ' dB');
  }
  if (id === 'spread' && f.spread) return 'Maximum side energy ' + format(Math.max(...f.spread) * 100, '%');
  if ((id === 'waterfall' || id === 'spectrum') && f.spectrum) {
    const peak = Math.max(...f.spectrum);
    const hz = MIN_HZ * (maxHz(f.rate) / MIN_HZ) ** ((f.spectrum.indexOf(peak) + 0.5) / SPECTRUM_BINS);
    return peak < -96 ? 'Silence' : 'Peak near ' + Math.round(hz) + ' Hz, ' + format(peak, ' dBFS');
  }
  return (f.mono ? 'Mono' : 'Stereo') + ' · ' + meters[id].description;
}

export function MeterCanvas({ id, engine, rate, mono, waterfall }: CanvasProps) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const el = ref.current;
    const ctx = el.getContext('2d');
    if (!ctx) return;
    let frame: Readings | null = null;
    let plot: ReturnType<typeof makePlot>;
    let w = 0, h = 0, pending = 0, nextLabel = 0, labelTimer = 0, visible = true;
    let isMono = mono;
    let range = historyScale();
    const background = document.createElement('canvas');

    function updateLabel() {
      clearTimeout(labelTimer);
      labelTimer = 0;
      if (!visible || document.hidden) return;
      const text = meters[id].name + ' · ' + describe(id, frame);
      if (el.getAttribute('aria-label') !== text) el.setAttribute('aria-label', text);
      nextLabel = frame ? performance.now() + 240 : 0;
    }

    function draw(time: number) {
      pending = 0;
      if (!visible || document.hidden || w < 80 || h < 60) return;
      if (!plot) {
        const scale = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(1600000 / (w * h)));
        el.width = Math.round(w * scale);
        el.height = Math.round(h * scale);
        ctx.setTransform(el.width / w, 0, 0, el.height / h, 0, 0);
        plot = makePlot({ ctx, w, h, mono: isMono, rate }, id, background, range, waterfall);
      }
      plot(frame);
      // Limit accessibility updates while ensuring the final paused value
      // is still published even when no further frames arrive.
      if (!frame || time >= nextLabel) updateLabel();
      else if (!labelTimer) labelTimer = window.setTimeout(updateLabel, nextLabel - time);
    }
    function schedule() {
      if (!pending && visible && !document.hidden) pending = requestAnimationFrame(draw);
    }
    const size = new ResizeObserver(([entry]) => {
      w = entry.contentRect.width;
      h = entry.contentRect.height;
      plot = undefined;
      schedule();
    });
    size.observe(el);
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      schedule();
    });
    observer.observe(el);
    const refreshLabels = () => { plot = undefined; schedule(); };
    document.fonts?.addEventListener('loadingdone', refreshLabels);
    document.addEventListener('visibilitychange', schedule);
    const remove = engine.observe(data => {
      // LUFS values and their ring buffer only change every 100 ms.
      if ((id === 'loudness' || id === 'history' || id === 'dynamics') && data?.loudness &&
          frame?.loudness?.blocks === data.loudness.blocks) return;
      frame = data;
      if (id === 'history') {
        const next = historyScale(frame);
        if (next.seconds !== range.seconds || next.low !== range.low || next.high !== range.high) {
          range = next;
          plot = undefined;
        }
      }
      if (data && isMono !== data.mono) {
        isMono = data.mono;
        plot = undefined;
      }
      waterfall?.add(data);
      schedule();
    });
    return () => {
      remove();
      document.fonts?.removeEventListener('loadingdone', refreshLabels);
      document.removeEventListener('visibilitychange', schedule);
      size.disconnect();
      observer.disconnect();
      cancelAnimationFrame(pending);
      clearTimeout(labelTimer);
      // Release the backing store promptly on memory-constrained WebKit.
      el.width = el.height = 1;
      background.width = background.height = 1;
    };
  }, [engine, id, rate, mono, waterfall]);
  return <canvas role="img" ref={ref} aria-label={meters[id].name} />;
}
