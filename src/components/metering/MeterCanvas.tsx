import { memo, useEffect, useRef } from 'react';
import { MeterId, meters } from '../../lib/metering/catalog';
import type { Readings } from '../../lib/metering/analyzer';
import type { MeterEngine } from '../../lib/metering/engine';
import { historyScale, makePlot, type Waterfall } from './charts';
import { balanceText, loudnessText, rmsValue, vuValue } from './instruments';
import { frequencyScale } from '../../lib/metering/frequency';
import { belowGate, describePitch, samePitchDisplay } from '../../lib/metering/notation';
import { observeProbe, probeCount } from './frequencyProbe';
import type { Settings } from '../../lib/metering/settings';

interface CanvasProps {
  id: MeterId;
  engine: MeterEngine;
  waterfall?: Waterfall;
  rate: number;
  mono: boolean;
  settings: Settings;
}

const format = (n: number, unit = '') => Number.isFinite(n) ?
  (Math.abs(n) < 0.05 ? 0 : n).toFixed(1) + unit : n === undefined ? 'pending' : 'silence';

function describe(id: MeterId, f: Readings | null, settings: Settings) {
  if (!f) return 'Waiting for audio';
  if (f.comparison) {
    const low = id === 'spectrum' ? frequencyScale(Math.max(f.rate,
      ...f.comparison.map(l => l.reading?.rate ?? 0)), settings.spectrum).low : 0;
    return f.comparison.map(({ label, reading }) => {
      if (!reading) return label + ' Ended';
      if (reading.rate / 2 <= low) return label + ' Outside frequency range';
      return label + ' ' + describe(id, reading, settings);
    }).join(' · ');
  }
  if (id === 'pitch' && f.pitch) return belowGate(f.pitch, settings.pitch)
    ? 'Below noise gate at ' + settings.pitch.gateDb + ' dBFS'
    : describePitch(f.pitch.frequencies, settings.pitch);
  if (id === 'levels' || id === 'vu') {
    const { levels, vu } = settings;
    const show = (data: Readings['left']) => {
      if (id === 'vu') return format(vuValue(data.vu, vu), ' VU') +
        (vu.cumulative === 'on' ? ', average ' + format(vuValue(data.meanVu, vu), ' VU') : '');
      const peak = format(data.peak, ' dBFS peak');
      const rms = format(rmsValue(data.rms, levels), ' dBFS RMS');
      return (levels.display === 'both' ? peak + ', ' + rms : levels.display === 'peak' ? peak : rms) +
        (levels.cumulative === 'on' ? ', cumulative ' + format(rmsValue(data.meanRms, levels), ' dBFS RMS') : '');
    };
    if (!f.left) return 'Waiting for audio';
    if (!f.right) return 'Mono ' + show(f.left);
    const ms = settings[id].channels === 'ms';
    return (ms ? 'Mid ' : 'Left ') + show(f.left) + (ms ? ', side ' : ', right ') + show(f.right);
  }
  if (f.loudness && id === 'loudness') {
    const titles = { integrated: 'Integrated', momentary: 'Momentary', shortTerm: 'Short-term' };
    const s = settings.loudness;
    const keys = [s.primary, ...Object.keys(titles).filter(k => k !== s.primary)];
    return keys.map(key => titles[key] + ' ' + loudnessText(f, key, s)).join(', ');
  }
  if (id === 'history' && f.history) {
    const m = 'Momentary ' + format(f.history.momentary, ' LUFS');
    const short = 'Short-term ' + format(f.history.shortTerm, ' LUFS');
    return settings.history.series === 'both' ? m + ', ' + short : settings.history.series === 'momentary' ? m : short;
  }
  if (id === 'correlation') {
    if (settings.correlation.mode === 'wide') return (f.correlation?.toFixed(2) ?? 'No signal') +
      (settings.correlation.cumulative === 'on' && f.meanCorrelation !== undefined ? ', average ' + f.meanCorrelation.toFixed(2) : '');
    const bands = f.bandCorrelation;
    if (!bands) return 'Waiting for audio';
    const { frequency } = frequencyScale(f.rate);
    const values = Array.from(bands, (v, i) => Math.round(frequency((i + 0.5) / bands.length)) +
      ' Hz ' + (Number.isFinite(v) ? v.toFixed(2) : 'silent'));
    return 'Multi-band · ' + values.join(', ');
  }
  if (id === 'balance') return (f.balance === undefined ? 'No signal' : balanceText(f.balance, settings.balance.readout)) +
    (settings.balance.cumulative === 'on' && f.meanBalance !== undefined ? ', average ' + balanceText(f.meanBalance, settings.balance.readout) : '');
  if (id === 'truePeak' && f.truePeak) {
    const { left, right } = f.truePeak;
    const maximum = settings.truePeak.readout === 'max';
    const db = (value: typeof left) => format(maximum ? value.hold : value.peak, ' dBTP');
    return (maximum ? 'Maximum ' : 'Current ') + (right ? 'left ' + db(left) + ', right ' + db(right) : db(left));
  }
  if (id === 'dynamics' && f.dynamics) {
    return 'Loudness range ' + format(f.dynamics.range, ' LU') + ', crest factor ' +
      format(f.dynamics.crest, ' dB') + ', peak to loudness ' + format(f.dynamics.plr, ' dB');
  }
  if (id === 'spread' && f.spread) return 'Maximum side energy ' + format(Math.max(...f.spread) * 100, '%');
  if (id === 'waterfall' || id === 'spectrum') {
    const data = id === 'spectrum' ? f.spectrum : f.waterfall;
    if (!data) return 'Waiting for audio';
    const peak = Math.max(...data);
    const axis = frequencyScale(f.rate, id === 'spectrum' ? settings.spectrum : undefined);
    const hz = axis.frequency((data.indexOf(peak) + 0.5) / data.length);
    return peak < settings[id].floor ? 'Silence' : 'Peak near ' + Math.round(hz) + ' Hz, ' + format(peak, ' dBFS');
  }
  if (id === 'image' && f.scope) return ({ vector: 'Mid/side vectorscope', xy: 'Left/right Lissajous', polar: 'Polar envelope' })[settings.image.mode];
  if (id === 'waveform' && f.wave) return (f.mono ? 'Mono' : settings.waveform.channels === 'ms' ? 'Mid/side' : 'Stereo') +
    ' · ' + settings.waveform.seconds + ' s · ' + settings.waveform.mode;
  return 'Waiting for audio';
}

export const MeterCanvas = memo(function MeterCanvas({ id, engine, rate, mono, waterfall, settings }: CanvasProps) {
  const ref = useRef<HTMLCanvasElement>(null);
  const points = probeCount(id, settings);
  useEffect(() => {
    const el = ref.current;
    const ctx = el.getContext('2d');
    if (!ctx) return;
    let frame: Readings | null = null;
    let plot: ReturnType<typeof makePlot>;
    let probe: number | undefined;
    let readout: string | void;
    let w = 0, h = 0, pending = 0, nextLabel = 0, labelTimer = 0, visible = true;
    let isMono = mono, sharedRate = rate, comparing = false;
    let range = historyScale(null, settings.history);
    const background = document.createElement('canvas');

    function updateLabel() {
      clearTimeout(labelTimer);
      labelTimer = 0;
      if (!visible || document.hidden) return;
      const text = meters[id].name + ' · ' + (readout || describe(id, frame, settings));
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
        plot = makePlot({ ctx, w, h, mono: isMono, rate: sharedRate, comparing, settings }, id, background, range, waterfall);
      }
      readout = plot(frame, probe);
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
    const observer = new IntersectionObserver(entries => {
      // A rotation or live reflow can take this tile out of view and back
      // before a single delivery. Paused meters need the final visibility.
      visible = entries[entries.length - 1].isIntersecting;
      schedule();
    });
    observer.observe(el);
    const refreshLabels = () => { plot = undefined; schedule(); };
    const unprobe = observeProbe(el, id, points, index => {
      probe = index;
      nextLabel = 0;
      schedule();
    });
    document.fonts?.addEventListener('loadingdone', refreshLabels);
    document.addEventListener('visibilitychange', schedule);
    // LUFS snapshots change every 100 ms and many pitch frames are
    // identical. Skip a paint only when every visible layer is unchanged.
    const unchanged = (last: Readings | null, next: Readings | null) => {
      if (!last || !next) return last === next;
      if (id === 'pitch') return last.pitch && next.pitch &&
        samePitchDisplay(last.pitch, next.pitch, settings.pitch);
      if (id === 'loudness' || id === 'history' || id === 'dynamics') {
        return next[id] && last[id]?.blocks === next[id].blocks;
      }
      return false;
    };
    const remove = engine.observe(data => {
      if (frame && data && (id === 'loudness' || id === 'history' || id === 'dynamics' || id === 'pitch')) {
        const before = frame.comparison, after = data.comparison;
        if (!before && !after && unchanged(frame, data)) return;
        if (before && after && before.length === after.length && after.every((layer, i) =>
          layer.label === before[i].label && unchanged(before[i].reading, layer.reading))) return;
      }
      frame = data;
      if (id === 'history') {
        const next = historyScale(frame, settings.history);
        if (next.seconds !== range.seconds || next.low !== range.low || next.high !== range.high) {
          range = next;
          plot = undefined;
        }
      }
      const nextMono = data?.comparison ? data.comparison.every(l => !l.reading || l.reading.mono) : data?.mono ?? mono;
      const nextRate = data?.comparison ? Math.max(rate, ...data.comparison.map(l => l.reading?.rate ?? 0)) : rate;
      if (isMono !== nextMono || comparing !== !!data?.comparison || sharedRate !== nextRate) {
        isMono = nextMono;
        comparing = !!data?.comparison;
        sharedRate = nextRate;
        plot = undefined;
      }
      waterfall?.add(data);
      schedule();
    }, id);
    return () => {
      unprobe?.();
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
  }, [engine, id, rate, mono, waterfall, settings, points]);
  return <canvas role="img" ref={ref} aria-label={meters[id].name}
    tabIndex={points ? 0 : undefined}
    aria-description={points ? 'Tap, hover or use the arrow keys to inspect frequencies.' : undefined} />;
}, (a, b) => a.engine === b.engine && a.id === b.id && a.rate === b.rate && a.mono === b.mono &&
  a.waterfall === b.waterfall && a.settings[a.id] === b.settings[b.id]);
