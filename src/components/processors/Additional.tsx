import { levelLimits } from '../../lib/analysis/levelOverlay';
import { fadeGain } from '../../lib/processors/dynamics';
import { useAppStore } from '../../store';
import type { Tools } from '../../lib/processors/model';
import { parameterReset } from '../parameterReset';
import { Choice, Slider } from './Controls';

export type Extra = Tools['deess' | 'declip' | 'clipper' | 'image' | 'fade'];
export function Additional({ effect: v, rate, mono }: { effect: Extra; rate: number; mono: boolean }) {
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
              const gain = fadeGain(t, v.curve);
              return 2 + j * 1.96 + ',' + (49 - 46 * gain);
            }).join(' ')}
          />
        </svg>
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
          {...levelLimits.deess}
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
        <p>Drag either dashed line to set the band RMS threshold. Teal shading shows sibilance reduction.</p>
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
        <div className="fx-label">Ceiling mode</div>
        <div
          className="fx-segment"
          role="group"
          aria-label="Ceiling mode"
          {...parameterReset(() => set({ ...v, truePeak: d.truePeak }))}
        >
          <button aria-pressed={!v.truePeak} onClick={() => set({ ...v, truePeak: false })}>
            Sample peak
          </button>
          <button aria-pressed={v.truePeak} onClick={() => set({ ...v, truePeak: true })}>
            True peak
          </button>
        </div>
        <Slider
          name="Ceiling"
          unit={v.truePeak ? 'dBTP' : 'dBFS'}
          {...levelLimits.clipper}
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
        {v.truePeak ? (
          <p>4× clipping with a 16× true-peak check after filtering. Lossy export or resampling can change peaks.</p>
        ) : (
          <label className="gate-check" {...parameterReset(() => set({ ...v, oversample: d.oversample }))}>
            <input
              type="checkbox"
              checked={v.oversample}
              onChange={(e) => set({ ...v, oversample: e.target.checked })}
            />
            4× oversampling
          </label>
        )}
        <p>Drag either dashed line to set the ceiling. Red tips show how much each channel loses.</p>
      </>
    );
  }
  const d = defaults.declip;
  return (
    <>
      <Slider
        name="Clip threshold"
        unit="dBFS"
        {...levelLimits.declip}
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
        Drag the dashed threshold just below the flat peaks. Teal tips show the restored part of each peak,
        including any audio above 0 dBFS.
      </p>
    </>
  );
}
