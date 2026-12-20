import { useEffect, useRef } from 'react';
import { useAppStore } from '../../store';
import { observePlaybackOutput } from '../../lib/useAudioPlayback';
import { coefficients, magnitude, type EQ } from '../../lib/processors/eq';
import { playbackDb } from '../../lib/loudnessMatch';
import { sourceSpectrum, tapSpectrum } from '../../lib/playbackSpectrum';

type Bounds = { low: number; high: number; x0: number; x1: number; y0: number; y1: number };

export function SpectrumKey({ eq = false }: { eq?: boolean } = {}) {
  const playing = useAppStore((s) => s.isPlaying);
  const on = useAppStore(
    (s) =>
      s.monitor?.kind === 'live' ||
      (s.monitor?.kind === 'rendered' && s.monitor.listen && s.monitor.effect.kind === 'eq'),
  );
  if (eq)
    return playing ? (
      <div className="eq-spectrum-key">
        <span>Input</span>
        <span>{on ? 'After EQ' : 'After EQ · predicted'}</span>
        <small>−90 to 0 dBFS</small>
      </div>
    ) : null;
  return playing ? (
    <span className="spectrum-key" aria-label="Live spectrum, −90 to 0 dBFS">
      −90 to 0 dBFS
    </span>
  ) : null;
}

export function LiveSpectrum({ low, high, x0, x1, y0, y1, eq, rate }: Bounds & { eq?: EQ; rate?: number }) {
  const playing = useAppStore((s) => s.isPlaying);
  const input = useRef<SVGPathElement>(null);
  const compare = !!eq;
  const plot = useRef<SVGPathElement>(null);
  useEffect(() => {
    if (!playing) return;
    const path = plot.current;
    const columns = Math.min(420, Math.ceil(x1 - x0));
    const xs = Array.from({ length: columns }, (_, i) => (x0 + ((x1 - x0) * (i + 0.5)) / columns).toFixed(1));
    let tap: ReturnType<typeof tapSpectrum>, dry: typeof tap;
    let original: ReturnType<typeof sourceSpectrum>;
    let last = 0,
      previous = -1,
      cached: EQ,
      response: Float32Array;
    function draw(path: SVGPathElement, levels: Float32Array, offset?: Float32Array) {
      let d = 'M' + x0 + ' ' + y1;
      for (let i = 0; i < columns; i++) {
        const y = y0 - (Math.max(-90, Math.min(0, levels[i] + (offset?.[i] ?? 0))) * (y1 - y0)) / 90;
        d += 'L' + xs[i] + ' ' + y.toFixed(1);
      }
      path.setAttribute('d', d + 'L' + x1 + ' ' + y1 + 'Z');
    }
    let visible = false;
    const stop = () => {
      dry?.stop();
      dry = undefined;
      input.current?.removeAttribute('d');
      tap?.stop();
      tap = null;
      path.removeAttribute('d');
    };
    const check = () => {
      if (!visible || document.hidden) stop();
    };
    const observer = new IntersectionObserver((entries) => {
      visible = entries.at(-1).isIntersecting;
      check();
    });
    observer.observe(path.ownerSVGElement);
    document.addEventListener('visibilitychange', check);
    const unsubscribe = observePlaybackOutput((node, nextSession, end) => {
      if (!visible || document.hidden) return;
      if (tap?.output !== node) {
        stop();
        tap = tapSpectrum(node, low, high, columns);
      }
      const levels = tap.read(nextSession);
      if (!levels) return;
      if (!compare) return draw(path, levels);
      const s = useAppStore.getState(),
        m = s.monitor,
        settings = s.trackTools.eq;
      let before = levels;
      if (m?.kind === 'live') {
        dry ??= tapSpectrum(node, low, high, columns, 1);
        before = dry.read(nextSession);
        if (!before) return;
      } else if (m?.kind === 'rendered' && m.listen && m.effect.kind === 'eq') {
        const audio = s.audioHistory[s.currentHistoryIndex].audioBuffer;
        original ??= sourceSpectrum(rate, low, high, columns);
        before = original(audio, end, playbackDb(s), previous === nextSession ? node.context.currentTime - last : 2);
        last = node.context.currentTime;
        previous = nextSession;
      } else if (cached !== settings) {
        cached = settings;
        const filters = coefficients(settings, rate);
        response = Float32Array.from(
          { length: columns },
          (_, i) => 20 * Math.log10(magnitude(filters, low * (high / low) ** ((i + 0.5) / columns), rate)),
        );
      }
      draw(input.current, before);
      draw(path, levels, before === levels ? response : undefined);
    });
    return () => {
      unsubscribe();
      observer.disconnect();
      document.removeEventListener('visibilitychange', check);
      stop();
    };
  }, [playing, low, high, x0, x1, y0, y1, compare, rate]);

  if (!playing) return null;
  return (
    <g pointerEvents="none" className="playback-spectrum" aria-hidden="true">
      {compare && (
        <path
          ref={input}
          data-spectrum="input"
          stroke="#bc4823"
          strokeWidth="1.3"
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
          fill="#eb64232b"
        />
      )}
      <path
        data-spectrum={compare ? 'output' : undefined}
        ref={plot}
        stroke={compare ? '#007464' : '#bc4823'}
        strokeWidth="1.2"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
        fill={compare ? '#00836c23' : '#eb642338'}
      />
    </g>
  );
}
