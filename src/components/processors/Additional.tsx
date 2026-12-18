import { useEffect, useRef } from 'react';
import { useAppStore } from '../../store';
import type { Tools } from '../../lib/processors/model';
import type { PlotProps } from '../EditorLayers';
import { parameterReset } from '../parameterReset';
import { peakColumns } from '../../lib/analysis/waveform';
import { Choice, Slider } from './Controls';

export type Extra = Tools['deess' | 'declip' | 'clipper' | 'image' | 'fade'];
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
        <div className="fx-label">Polarity</div>
        <div className="fx-buttons" role="group" aria-label="Channel polarity">
          {(['invertLeft', 'invertRight'] as const).map((key) => (
            <button
              key={key}
              aria-pressed={v[key]}
              title="Reverse signal polarity (180°)"
              {...parameterReset(() => set({ ...v, [key]: false }))}
              onClick={() => set({ ...v, [key]: !v[key] })}
            >
              <span aria-hidden="true">Ø</span>
              {key === 'invertLeft' ? 'Invert left' : 'Invert right'}
            </button>
          ))}
        </div>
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
            <p>
              Bass below the crossover blends to mono after panning. Higher frequencies keep their stereo placement.
            </p>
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
  if (v.kind === 'clipper') {
    const d = defaults.clipper;
    return (
      <>
        <div
          className="fx-segment"
          role="group"
          aria-label="Clipping curve"
          {...parameterReset(() => set({ ...v, soft: d.soft }))}
        >
          <button aria-pressed={!v.soft} onClick={() => set({ ...v, soft: false })}>
            Hard
          </button>
          <button aria-pressed={v.soft} onClick={() => set({ ...v, soft: true })}>
            Soft
          </button>
        </div>
        <Slider
          name="Ceiling"
          unit="dBFS"
          min={-24}
          max={0}
          step={0.1}
          value={v.ceiling}
          neutral={d.ceiling}
          change={(ceiling) => set({ ...v, ceiling })}
        />
        {v.soft && (
          <Slider
            name="Soft knee"
            unit="dB"
            min={0.5}
            max={12}
            step={0.5}
            value={v.knee}
            neutral={d.knee}
            change={(knee) => set({ ...v, knee })}
          />
        )}
        <p>
          {v.soft ? 'Rounding starts ' + v.knee + ' dB below the ceiling.' : 'Cuts peaks at the ceiling.'} No makeup
          gain.
        </p>
        <label className="gate-check" {...parameterReset(() => set({ ...v, oversample: d.oversample }))}>
          <input type="checkbox" checked={v.oversample} onChange={(e) => set({ ...v, oversample: e.target.checked })} />
          4× oversampling
        </label>
        <p>Red marks show clipped peaks by channel. Taller bars mean more reduction. Check true peaks before export.</p>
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
        Set the threshold just below flattened peaks. Orange marks show restored peaks by channel. Taller bars mean more
        restoration. Peaks can exceed 0 dBFS.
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
  const wave = useAppStore((s) => s.blend > -100);
  const result = monitor?.kind === 'rendered' && monitor.listen && monitor.trace ? monitor : null;
  useEffect(() => {
    if (!result || !size.width || !size.height) return;
    const { trace, effect } = result;
    const canvas = ref.current,
      dpr = Math.min(2, devicePixelRatio);
    const w = (canvas.width = Math.round(size.width * dpr));
    const h = (canvas.height = Math.round(size.height * dpr));
    const ctx = canvas.getContext('2d');
    const pane = h / audio.channels;
    const start = (view.startX * audio.audioBuffer.length) / trace.step;
    const scale = ((view.endX - view.startX) * audio.audioBuffer.length) / trace.step / w;
    const color = effect.kind === 'deess' ? '#008369' : effect.kind === 'clipper' ? '#ca1643' : '#d44a0c';
    ctx.fillStyle = color;
    // A peak may be much shorter than one pixel. Keep the largest change
    // visible at each zoom level, separately for the two channel panes.
    for (let c = 0; c < audio.channels; c++) {
      const values = c === 1 && trace.right ? trace.right : trace.values;
      for (let x = 0; x < w; x++) {
        let amount = 0;
        for (let j = Math.floor(start + x * scale); j < Math.ceil(start + (x + 1) * scale); j++)
          amount = Math.max(amount, values[j] ?? 0);
        if (!amount) continue;
        const level = Math.min(1, amount / trace.scale);
        ctx.globalAlpha = effect.kind === 'deess' ? 0.36 * level : 0.1 + 0.28 * level;
        ctx.fillRect(x, c * pane, 1, pane);
        ctx.globalAlpha = 0.95;
        ctx.fillRect(x, c * pane, 1, (2 + 13 * level) * dpr);
      }
    }
    if (!wave || result.removed || (effect.kind !== 'clipper' && effect.kind !== 'declip')) return;
    const y = (amp: number, c: number) => (c + 0.5 - 0.47 * Math.max(-1, Math.min(1, amp))) * pane;
    if (effect.kind === 'clipper') {
      ctx.strokeStyle = color;
      ctx.globalAlpha = 0.7;
      ctx.lineWidth = dpr;
      ctx.setLineDash([5 * dpr, 4 * dpr]);
      ctx.beginPath();
      for (let c = 0; c < audio.channels; c++)
        for (const sign of [-1, 1]) {
          const at = y(sign * 10 ** (effect.ceiling / 20), c);
          ctx.moveTo(0, at);
          ctx.lineTo(w, at);
        }
      ctx.stroke();
    }
    // Paint the difference between dry and wet waveform extrema. Reuse
    // the editor's peak index and yield between batches on long tracks.
    const before = peakColumns(audio.audioBuffer, view, w);
    const after = peakColumns(result.buffer, view, w);
    const polarity = effect.kind === 'clipper' ? 1 : -1;
    ctx.globalAlpha = 1;
    let frame = 0;
    const draw = () => {
      const deadline = performance.now() + 4;
      do {
        const a = before.next(),
          b = after.next();
        if (a.done === true || b.done === true) return;
        const { channel, x, highs, lows } = a.value;
        for (let i = 0; i < highs.length; i++) {
          const mark = (original: number, processed: number) => {
            if ((Math.abs(original) - Math.abs(processed)) * polarity < 1e-7) return;
            const top = y(original, channel),
              bottom = y(processed, channel);
            ctx.fillRect(x + i, Math.min(top, bottom), 1, Math.max(2 * dpr, Math.abs(top - bottom)));
          };
          if (highs[i] > 0) mark(highs[i], b.value.highs[i]);
          if (lows[i] < 0) mark(lows[i], b.value.lows[i]);
        }
      } while (performance.now() < deadline);
      frame = requestAnimationFrame(draw);
    };
    draw();
    return () => cancelAnimationFrame(frame);
  }, [result, view, size, audio, wave]);
  if (!result) return null;
  const label =
    result.effect.kind === 'deess'
      ? 'Sibilance reduction'
      : result.effect.kind === 'clipper'
        ? 'Clipped peaks'
        : 'Restored peaks';
  return <canvas className="plot-layer gate-envelope" ref={ref} role="img" aria-label={label} />;
}
