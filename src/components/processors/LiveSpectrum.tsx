import { useEffect, useRef } from 'react';
import { useAppStore } from '../../store';
import { observePlaybackOutput } from '../../lib/useAudioPlayback';
import { tapSpectrum } from '../../lib/playbackSpectrum';

type Bounds = { low: number; high: number; x0: number; x1: number; y0: number; y1: number };

export function SpectrumKey() {
  const playing = useAppStore((s) => s.isPlaying);
  return playing ? (
    <span className="spectrum-key" aria-label="Live spectrum, −90 to 0 dBFS">
      −90 to 0 dBFS
    </span>
  ) : null;
}

export function LiveSpectrum({ low, high, x0, x1, y0, y1 }: Bounds) {
  const playing = useAppStore((s) => s.isPlaying);
  const plot = useRef<SVGPathElement>(null);
  useEffect(() => {
    if (!playing) return;
    const path = plot.current;
    const columns = Math.min(420, Math.ceil(x1 - x0));
    const xs = Array.from({ length: columns }, (_, i) => (x0 + ((x1 - x0) * (i + 0.5)) / columns).toFixed(1));
    let tap: ReturnType<typeof tapSpectrum>;
    let visible = false;
    const stop = () => {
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
    const unsubscribe = observePlaybackOutput((node, nextSession) => {
      if (!visible || document.hidden) return;
      if (tap?.output !== node) {
        stop();
        tap = tapSpectrum(node, low, high, columns);
      }
      const levels = tap.read(nextSession);
      if (!levels) return;
      let d = 'M' + x0 + ' ' + y1;
      for (let i = 0; i < columns; i++) {
        const y = y0 - (Math.min(0, levels[i]) * (y1 - y0)) / 90;
        d += 'L' + xs[i] + ' ' + y.toFixed(1);
      }
      path.setAttribute('d', d + 'L' + x1 + ' ' + y1 + 'Z');
    });
    return () => {
      unsubscribe();
      observer.disconnect();
      document.removeEventListener('visibilitychange', check);
      stop();
    };
  }, [playing, low, high, x0, x1, y0, y1]);

  if (!playing) return null;
  return (
    <g pointerEvents="none" className="playback-spectrum" aria-hidden="true">
      <path
        ref={plot}
        stroke="#bc4823"
        strokeWidth="1.2"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
        fill="#eb642338"
      />
    </g>
  );
}
