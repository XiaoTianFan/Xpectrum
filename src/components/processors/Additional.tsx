import { useEffect, useRef } from 'react';
import { useAppStore } from '../../store';
import type { Tools } from '../../lib/processors/model';
import type { PlotProps } from '../EditorLayers';
import { parameterReset } from '../parameterReset';
import { Choice, Slider } from './Controls';

export type Extra = Tools['deess' | 'declip' | 'image' | 'fade'];
export function Additional({
  effect: v,
  rate,
  mono,
  close,
}: {
  effect: Extra;
  rate: number;
  mono: boolean;
  close: () => void;
}) {
  const set = useAppStore.getState().setEffect;
  const defaults = useAppStore.getInitialState().trackTools;
  const selected = useAppStore((s) => s.selections.length);
  if (v.kind === 'fade')
    return (
      <>
        <p>
          {selected
            ? 'Fade each selected time range separately.'
            : 'Fade the full recording, or draw a time range first.'}
        </p>
        <div className="fx-segment" {...parameterReset(() => set({ ...v, direction: 'in' }))}>
          {(['in', 'out'] as const).map((direction) => (
            <button key={direction} aria-pressed={v.direction === direction} onClick={() => set({ ...v, direction })}>
              Fade {direction}
            </button>
          ))}
        </div>
        <Choice
          name="Fade curve"
          value={v.curve}
          neutral="smooth"
          change={(curve) => set({ ...v, curve })}
          options={[
            ['smooth', 'Smooth S-curve'],
            ['linear', 'Linear'],
            ['power', 'Equal power'],
            ['slow', 'Exponential (square)'],
          ]}
        />
        <svg viewBox="0 0 200 52" className="w-full rounded bg-white" aria-label={'Fade ' + v.direction + ' curve'}>
          <polyline
            stroke="#002fa7"
            strokeWidth="2"
            fill="none"
            points={Array.from({ length: 101 }, (_, j) => {
              const t = (v.direction === 'in' ? j : 100 - j) / 100;
              const gain =
                v.curve === 'smooth'
                  ? t * t * (3 - 2 * t)
                  : v.curve === 'slow'
                    ? t * t
                    : v.curve === 'power'
                      ? Math.sin((t * Math.PI) / 2)
                      : t;
              return 2 + j * 1.96 + ',' + (49 - 46 * gain);
            }).join(' ')}
          />
        </svg>
        <button className="fx-view" onClick={close}>
          View on timeline
        </button>
      </>
    );
  if (v.kind === 'image')
    return (
      <>
        <p>
          {mono
            ? 'Place this mono signal in a stereo output.'
            : 'Set channel gains before width and equal-power panning.'}
        </p>
        {(['left', 'right'] as const).map((key) => (
          <div key={key}>
            <Slider
              name={key === 'left' ? 'Left gain' : 'Right gain'}
              unit="dB"
              min={-60}
              max={18}
              step={0.1}
              value={v[key]}
              neutral={0}
              change={(n) => set({ ...v, [key]: n })}
            />
          </div>
        ))}
        <Slider name="Pan" unit="°" min={-90} max={90} value={v.pan} neutral={0} change={(pan) => set({ ...v, pan })} />
        <div className="gate-stats">
          <span>Left</span>
          <span>Center</span>
          <span>Right</span>
        </div>
        {!mono && (
          <Slider
            name="Stereo width"
            unit="%"
            min={0}
            max={200}
            value={v.width}
            neutral={100}
            change={(width) => set({ ...v, width })}
          />
        )}
        {!mono && <p>0% folds to mono. Widths over 100% boost the side signal.</p>}
        <label className="gate-check" {...parameterReset(() => set({ ...v, monoLows: defaults.image.monoLows }))}>
          <input
            type="checkbox"
            checked={v.monoLows}
            onChange={(event) => set({ ...v, monoLows: event.target.checked })}
          />
          Mono lows
        </label>
        {v.monoLows && (
          <>
            <Slider
              name="Crossover"
              unit="Hz"
              min={20}
              max={1000}
              log
              value={v.crossover}
              neutral={defaults.image.crossover}
              change={(crossover) => set({ ...v, crossover })}
            />
            <p>Bass below the crossover blends to mono after panning. Higher frequencies keep their stereo placement.</p>
          </>
        )}
      </>
    );
  if (v.kind === 'deess') {
    const d = defaults.deess,
      max = Math.floor(Math.min(16000, rate * 0.45));
    return (
      <>
        <Slider
          name="Center frequency"
          unit="Hz"
          min={1000}
          max={max}
          log
          value={Math.min(max, v.frequency)}
          neutral={Math.min(max, d.frequency)}
          change={(frequency) => set({ ...v, frequency })}
        />
        <Slider
          name="Threshold"
          unit="dBFS"
          min={-65}
          max={0}
          step={0.5}
          value={v.threshold}
          neutral={d.threshold}
          change={(threshold) => set({ ...v, threshold })}
        />
        <Slider
          name="Max reduction"
          unit="dB"
          min={1}
          max={30}
          value={v.reduction}
          neutral={d.reduction}
          change={(reduction) => set({ ...v, reduction })}
        />
        <Slider
          name="Release"
          unit="ms"
          min={5}
          max={300}
          value={v.release}
          neutral={d.release}
          change={(release) => set({ ...v, release })}
        />
        <p>Teal shading shows the strength of sibilance reduction across both channels.</p>
        <button className="fx-view" onClick={close}>
          View on timeline
        </button>
      </>
    );
  }
  const d = defaults.declip;
  return (
    <>
      <Slider
        name="Clip threshold"
        unit="dBFS"
        min={-18}
        max={0}
        step={0.01}
        value={v.threshold}
        neutral={d.threshold}
        change={(threshold) => set({ ...v, threshold })}
      />
      <Slider
        name="Restoration"
        unit="%"
        min={0}
        max={100}
        value={v.strength}
        neutral={d.strength}
        change={(strength) => set({ ...v, strength })}
      />
      <Slider
        name="Max plateau"
        unit="ms"
        min={0.1}
        max={20}
        step={0.1}
        value={v.maxMs}
        neutral={d.maxMs}
        change={(maxMs) => set({ ...v, maxMs })}
      />
      <p>
        Set the threshold just below flattened peaks. Orange marks show estimated repairs. Restored peaks can exceed 0
        dBFS.
      </p>
      <button className="fx-view" onClick={close}>
        View on timeline
      </button>
    </>
  );
}

export function RepairLayer({ size, view, audio }: PlotProps) {
  const ref = useRef<HTMLCanvasElement>(null);
  const monitor = useAppStore((s) => s.monitor);
  const effect = monitor?.kind === 'rendered' && monitor.listen ? monitor.effect : null;
  const trace = monitor?.kind === 'rendered' && monitor.listen ? monitor.trace : null;
  useEffect(() => {
    if (!trace || !size.width || !size.height) return;
    const canvas = ref.current,
      dpr = Math.min(2, devicePixelRatio);
    const w = (canvas.width = Math.round(size.width * dpr)),
      h = (canvas.height = Math.round(size.height * dpr));
    const ctx = canvas.getContext('2d');
    const start = (view.startX * audio.audioBuffer.length) / trace.step;
    const scale = ((view.endX - view.startX) * audio.audioBuffer.length) / trace.step / w;
    ctx.fillStyle = effect.kind === 'deess' ? '#008369' : '#d44a0c';
    for (let x = 0; x < w; x++) {
      let v = 0;
      for (let j = Math.floor(start + x * scale); j < Math.ceil(start + (x + 1) * scale); j++)
        v = Math.max(v, trace.values[j] ?? 0);
      if (!v) continue;
      const level = Math.min(1, v / trace.scale);
      ctx.globalAlpha = 0.36 * level;
      ctx.fillRect(x, 0, 1, h);
      ctx.globalAlpha = 0.96;
      for (let c = 0; c < audio.channels; c++) ctx.fillRect(x, (c * h) / audio.channels, 1, (2 + 12 * level) * dpr);
    }
  }, [trace, view, size, effect, audio]);
  return trace ? (
    <canvas
      className="plot-layer gate-envelope"
      ref={ref}
      role="img"
      aria-label={effect.kind === 'deess' ? 'Sibilance reduction' : 'Restored peaks'}
    />
  ) : null;
}
