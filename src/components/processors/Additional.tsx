import { StereoWidth } from './StereoWidth';
import { levelLimits } from '../../lib/analysis/levelOverlay';
import { FadeCurve } from './FadeCurve';
import { useAppStore } from '../../store';
import type { Tools } from '../../lib/processors/model';
import { parameterReset } from '../parameterReset';
import { Choice, Slider } from './Controls';

export type Extra = Tools['deplosive' | 'deess' | 'declip' | 'clipper' | 'image' | 'fade'];
export function Additional({ effect: v, rate, mono }: { effect: Extra; rate: number; mono: boolean }) {
  const set = useAppStore.getState().setEffect;
  const defaults = useAppStore.getInitialState().trackTools;
  const selected = useAppStore((s) => s.selections.length);
  const inverted = useAppStore((s) => s.selectionInverted);
  if (v.kind === 'fade')
    return (
      <>
        <p>
          {selected
            ? inverted ? 'Fade the time ranges outside the selection.' : 'Fade each selected time range separately.'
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
        <FadeCurve value={v} />
      </>
    );
  if (v.kind === 'image')
    return (
      <>
        {mono && <p>Place this mono signal in a stereo output.</p>}
        <Slider name="Pan" unit="°" min={-90} max={90} value={v.pan} neutral={0} change={(pan) => set({ ...v, pan })} />
        <div className="gate-stats">
          <span>Left</span>
          <span>Center</span>
          <span>Right</span>
        </div>
        <StereoWidth value={v} rate={rate} mono={mono} />
      </>
    );
  if (v.kind === 'deplosive') {
    const d = defaults.deplosive;
    return (
      <>
        <Slider name="Sensitivity" unit="%" min={0} max={100} value={v.sensitivity} neutral={d.sensitivity}
          change={(sensitivity) => set({ ...v, sensitivity })} />
        <Slider name="Stress" unit="%" min={0} max={100} value={v.stress} neutral={d.stress}
          change={(stress) => set({ ...v, stress })} />
        <Slider name="Frequency limit" unit="Hz" min={40} max={500} value={v.frequency} neutral={d.frequency}
          change={(frequency) => set({ ...v, frequency })} />
        <p>Teal marks short bass bursts such as pops and mic bumps. Stress sets the maximum reduction
          ({(0.24 * v.stress).toFixed(1)} dB) below the frequency limit.</p>
      </>
    );
  }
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
          name="Attack"
          unit="ms"
          min={0}
          max={50}
          step={0.5}
          value={v.attack}
          neutral={d.attack}
          change={(attack) => set({ ...v, attack })}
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
        <p>A longer attack preserves more of the initial consonant. Drag a dashed line to set the band RMS threshold.</p>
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
          <p>16× clipping with a 16× true-peak check after filtering. Lossy export or resampling can change peaks.</p>
        ) : (
          <label className="gate-check" {...parameterReset(() => set({ ...v, oversample: d.oversample }))}>
            <input
              type="checkbox"
              checked={v.oversample}
              onChange={(e) => set({ ...v, oversample: e.target.checked })}
            />
            16× oversampling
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
