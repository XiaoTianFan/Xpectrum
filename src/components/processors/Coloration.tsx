import { useState } from 'react';
import { ChevronDown, Power } from 'lucide-react';
import { colorBands, defaultColoration, type Coloration, type Saturation } from '../../lib/processors/coloration';
import { useAppStore } from '../../store';
import { parameterReset } from '../parameterReset';
import { Choice, Slider } from './Controls';
import { BandEditor } from './BandEditor';
import { SpectrumKey } from './LiveSpectrum';

const stages = [
  ['saturation', 'Saturation'],
  ['overdrive', 'Overdrive'],
  ['exciter', 'Exciter'],
  ['formant', 'Formant'],
] as const;
type Stage = (typeof stages)[number][0];

function Style({ style, change }: { style: Saturation['style']; change: (style: Saturation['style']) => void }) {
  return (
    <Choice
      name="Saturation style"
      neutral="tape"
      value={style}
      change={change}
      options={[
        ['tape', 'Tape · round'],
        ['tube', 'Tube · asymmetric'],
        ['soft', 'Soft · symmetric'],
      ]}
    />
  );
}

function Saturator({
  value,
  rate,
  set,
}: {
  value: Coloration['saturation'];
  rate: number;
  set: (patch: Partial<Coloration['saturation']>) => void;
}) {
  const selection = useState(0);
  const { bands, multi } = value;
  const toggle = (multi: boolean) => set({ multi, bands: bands.length ? bands : colorBands(rate, value) });
  return (
    <>
      <div className="fx-segment" {...parameterReset(() => toggle(false))}>
        <button aria-pressed={!multi} onClick={() => toggle(false)}>
          Full band
        </button>
        <button aria-pressed={multi} onClick={() => toggle(true)}>
          Multiband
        </button>
      </div>
      {multi ? (
        <>
          <SpectrumKey />
          <BandEditor
            drive
            rate={rate}
            selection={selection}
            bands={bands.map(({ drive, ...b }) => ({ ...b, amount: drive }))}
            change={(next) => set({ bands: next.map(({ amount, ...b }) => ({ ...b, drive: amount })) })}
            reset={() => set({ bands: colorBands(rate, defaultColoration(rate).saturation) })}
            extra={(j) => (
              <Style
                style={bands[j].style}
                change={(style) =>
                  set({
                    bands: bands.map((b, i) => (i === j ? { ...b, style } : b)),
                  })
                }
              />
            )}
          />
        </>
      ) : (
        <>
          <Style style={value.style} change={(style) => set({ style })} />
          <Slider
            name="Drive"
            unit="dB"
            min={0}
            max={24}
            step={0.5}
            neutral={6}
            value={value.drive}
            change={(drive) => set({ drive })}
          />
        </>
      )}
    </>
  );
}

export function ColorationControls({ value, rate }: { value: Coloration; rate: number }) {
  const [open, show] = useState<Stage>('saturation');
  const defaults = defaultColoration(rate);
  const { overdrive, exciter, formant } = value;
  const set = (patch: Partial<Coloration>) => useAppStore.getState().setEffect({ ...value, ...patch });
  const update = <K extends Stage>(key: K, patch: Partial<Coloration[K]>) =>
    set({ [key]: { ...value[key], ...patch } });
  return (
    <>
      {stages.map(([key, name]) => {
        const on = value[key].on;
        const expanded = open === key;
        return (
          <div className="color-stage" key={key}>
            <div>
              <button
                aria-pressed={on}
                aria-label={'Enable ' + name}
                title={'Enable ' + name}
                {...parameterReset(() => update(key, { on: defaults[key].on }))}
                onClick={() => {
                  update(key, { on: !on });
                  if (!on) show(key);
                }}
              >
                <Power size={16} />
              </button>
              <button aria-expanded={expanded} onClick={() => show(expanded ? null : key)}>
                {name}
                <span>{on ? 'On' : 'Off'}</span>
                <ChevronDown size={16} />
              </button>
            </div>
            {expanded && (
              <fieldset disabled={!on}>
                {key === 'saturation' && (
                  <Saturator value={value.saturation} rate={rate} set={(v) => update('saturation', v)} />
                )}
                {key === 'overdrive' && (
                  <>
                    <Choice
                      name="Overdrive style"
                      value={overdrive.style}
                      neutral={defaults.overdrive.style}
                      options={[
                        ['crunch', 'Crunch'],
                        ['diode', 'Diode'],
                        ['fold', 'Wavefold'],
                      ]}
                      change={(style) => update('overdrive', { style })}
                    />
                    <Slider
                      name="Overdrive gain"
                      unit="dB"
                      min={0}
                      max={36}
                      step={0.5}
                      neutral={defaults.overdrive.drive}
                      value={overdrive.drive}
                      change={(drive) => update('overdrive', { drive })}
                    />
                    <Slider
                      name="Tone"
                      unit="Hz"
                      min={500}
                      max={Math.min(18000, Math.floor(rate * 0.45))}
                      log
                      neutral={defaults.overdrive.tone}
                      value={overdrive.tone}
                      change={(tone) => update('overdrive', { tone })}
                    />
                  </>
                )}
                {key === 'exciter' && (
                  <>
                    <Choice
                      name="Harmonics"
                      value={exciter.harmonics}
                      neutral={defaults.exciter.harmonics}
                      options={[
                        ['even', 'Even harmonics'],
                        ['odd', 'Odd harmonics'],
                        ['both', 'Even + odd'],
                      ]}
                      change={(harmonics) => update('exciter', { harmonics })}
                    />
                    <Slider
                      name="Above"
                      unit="Hz"
                      min={150}
                      max={Math.min(12000, Math.floor(rate * 0.35))}
                      log
                      neutral={defaults.exciter.frequency}
                      value={exciter.frequency}
                      change={(frequency) => update('exciter', { frequency })}
                    />
                    <Slider
                      name="Excitation"
                      unit="%"
                      min={0}
                      max={100}
                      neutral={defaults.exciter.amount}
                      value={exciter.amount}
                      change={(amount) => update('exciter', { amount })}
                    />
                  </>
                )}
                {key === 'formant' && (
                  <>
                    <Slider
                      name="Formant shift"
                      unit="st"
                      min={-12}
                      max={12}
                      step={0.1}
                      neutral={0}
                      value={formant.shift}
                      change={(shift) => update('formant', { shift })}
                    />
                    <Slider
                      name="Smoothing"
                      unit="Hz"
                      min={60}
                      max={400}
                      neutral={defaults.formant.smoothing}
                      value={formant.smoothing}
                      change={(smoothing) => update('formant', { smoothing })}
                    />
                    <p>Shift resonances in semitones while keeping the original notes and timing.</p>
                  </>
                )}
              </fieldset>
            )}
          </div>
        );
      })}
      <Slider
        name="Wet mix"
        unit="%"
        min={0}
        max={100}
        neutral={defaults.mix}
        value={value.mix}
        change={(mix) => set({ mix })}
      />
      <Slider
        name="Output"
        unit="dB"
        min={-24}
        max={12}
        step={0.1}
        neutral={0}
        value={value.output}
        change={(output) => set({ output })}
      />
    </>
  );
}
