import { memo, useEffect, useRef, useSyncExternalStore, type PointerEvent, type ReactNode } from 'react';
import { Pause, Play, Repeat, Volume2 } from 'lucide-react';
import { clamp, pitchAt, chartWidth, chartHeight, type Settings, type Render } from '../../lib/sonify/model';
import type { useAudition } from './audition';

type Transport = ReturnType<typeof useAudition>;
const ticks = [0, 0.25, 0.5, 0.75, 1];

function time(value: number) {
  return value.toFixed(value < 1 && value > 0 ? 2 : 1);
}
function hz(f: number) {
  return f >= 1000 ? +(f / 1000).toFixed(1) + ' kHz' : Math.round(f) + ' Hz';
}

function Playhead({ clock }: { clock: Transport['clock'] }) {
  const progress = useSyncExternalStore(clock.subscribe, clock.read);
  return <span className="mts-cursor" style={{ left: progress * 100 + '%' }} />;
}

function Scrubber({ player, len, disabled }: { player: Transport; len: number; disabled: boolean }) {
  const progress = useSyncExternalStore(player.clock.subscribe, player.clock.read);
  return (
    <>
      <input
        type="range"
        min={0}
        max={1}
        step={0.0001}
        value={progress}
        aria-label="Seek sound preview"
        aria-valuetext={time(progress * len) + ' seconds'}
        disabled={disabled}
        style={{ backgroundSize: progress * 100 + '% 4px, 100% 4px' }}
        onChange={(e) => player.seek(e.target.valueAsNumber)}
      />
      <span>
        {time(progress * len)} / {time(len)} s
      </span>
    </>
  );
}

export function Surface({
  label,
  player,
  children,
  canSeek = true,
}: {
  label: string;
  player: Transport;
  children: ReactNode;
  canSeek?: boolean;
}) {
  function seek(e: PointerEvent<HTMLDivElement>) {
    const b = e.currentTarget.getBoundingClientRect();
    player.seek(clamp((e.clientX - b.left) / b.width));
  }
  return (
    <div
      className="mts-surface"
      role="img"
      aria-label={label}
      data-seek={canSeek}
      onPointerDown={(e) => {
        if (!canSeek || !e.isPrimary || e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        seek(e);
      }}
      onPointerMove={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) seek(e);
      }}
    >
      {children}
      {canSeek && <Playhead clock={player.clock} />}
    </div>
  );
}

// The two images are painted once per render. A moving playhead never
// repaints the spectra or reads the underlying media again.
export const Picture = memo(function Picture({
  image,
  strip,
}: {
  image?: Render['image'];
  strip?: HTMLCanvasElement;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!image && !strip) return;
    canvas.width = (image ?? strip).width;
    canvas.height = (image ?? strip).height;
    const ctx = canvas.getContext('2d');
    if (strip) ctx.drawImage(strip, 0, 0);
    else {
      const data = ctx.createImageData(image.width, image.height);
      data.data.set(image.pixels);
      ctx.putImageData(data, 0, 0);
    }
  }, [image, strip]);
  return <canvas ref={ref} />;
});

const Spectrum = memo(function Spectrum({ chart }: { chart: Uint8Array }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const ctx = ref.current.getContext('2d');
    const img = ctx.createImageData(chartWidth, chartHeight);
    for (let i = 0; i < chart.length; i++) {
      const x = chart[i] / 255;
      img.data[4 * i] = 255 * (1 - x);
      img.data[4 * i + 1] = 252 - 205 * x;
      img.data[4 * i + 2] = 250 - 83 * x;
      img.data[4 * i + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
  }, [chart]);
  return <canvas ref={ref} width={chartWidth} height={chartHeight} />;
});

export function Preview({
  result,
  settings,
  player,
  status,
  error,
  available,
  edit,
}: {
  result?: Render;
  settings: Settings;
  player: Transport;
  status: string;
  error: string;
  available: boolean;
  edit: boolean;
}) {
  const len = result ? result.planes[0].length / result.rate : settings.seconds;
  return (
    <>
      <div className="mts-heading">
        <strong>Sound preview</strong>
        {status ? (
          <span role="status">{status}</span>
        ) : edit && result ? (
          <button
            aria-pressed={player.dry}
            onClick={() => player.setDry(!player.dry)}
            disabled={!available}
            title="Compare with the unprocessed audio"
          >
            <Volume2 size={15} />
            Original
          </button>
        ) : null}
      </div>
      <div className="mts-chart">
        <div className="mts-freq" aria-hidden>
          {ticks.map((x) => (
            <span key={x}>{hz(pitchAt(1 - x, settings))}</span>
          ))}
        </div>
        <div className="mts-plot">
          <Surface label="Rendered audio spectrum" player={player} canSeek={!!result}>
            {result && (
              <Spectrum chart={player.dry && result.originalChart ? result.originalChart : result.chart} />
            )}
          </Surface>
          <div className="mts-time" aria-hidden>
            {ticks.map((x) => (
              <span key={x}>{time(x * len)} s</span>
            ))}
          </div>
        </div>
      </div>
      {error ? (
        <p role="alert" className="mts-error">
          {error}
        </p>
      ) : result?.peak > 1 ? (
        <p role="alert" className="mts-error">
          Peak +{(20 * Math.log10(result.peak)).toFixed(1)} dBFS. Lower gain before exporting.
        </p>
      ) : (
        result?.note && (
          <p role="status" className="mts-note">
            {result.note}
          </p>
        )
      )}
      <div className="mts-transport">
        <button
          aria-label={player.playing ? 'Pause preview' : 'Play preview'}
          className="mts-play"
          disabled={!available && !player.playing}
          onClick={() => void player.toggle()}
        >
          <>{player.playing ? <Pause size={18} fill="currentColor" /> : <Play size={18} fill="currentColor" />}</>
        </button>
        <button aria-label="Loop preview" aria-pressed={player.loop} onClick={() => player.setLoop(!player.loop)}>
          <Repeat size={17} />
        </button>
        <Scrubber player={player} len={len} disabled={!result} />
      </div>
    </>
  );
}
