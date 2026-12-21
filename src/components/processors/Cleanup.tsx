import { parameterReset } from '../parameterReset';
import type { Tools } from '../../lib/processors/model';
import { useAppStore } from '../../store';
import { Slider } from './Controls';

export function Cleanup({ value: v }: { value: Tools['dereverb' | 'dewind' | 'debreath'] }) {
  const { setEffect } = useAppStore.getState();
  const defaults = useAppStore.getInitialState().trackTools;
  if (v.kind === 'debreath') {
    const d = defaults.debreath;
    const mode = (mode: typeof d.mode) => setEffect({ ...v, mode });
    return (
      <>
        <Slider
          name="Sensitivity"
          min={0}
          max={100}
          unit="%"
          value={v.sensitivity}
          neutral={d.sensitivity}
          change={(sensitivity) => setEffect({ ...v, sensitivity })}
        />
        <div className="fx-segment" role="group" aria-label="Breath treatment" {...parameterReset(() => mode(d.mode))}>
          <button aria-pressed={v.mode === 'attenuate'} onClick={() => mode('attenuate')}>
            Attenuate
          </button>
          <button aria-pressed={v.mode === 'gate'} onClick={() => mode('gate')}>
            Gate (−∞)
          </button>
        </div>
        {v.mode === 'attenuate' && (
          <Slider
            name="Reduction"
            min={1}
            max={48}
            step={0.5}
            unit="dB"
            value={v.reduction}
            neutral={d.reduction}
            change={(reduction) => setEffect({ ...v, reduction })}
          />
        )}
        <Slider
          name="Edge fade"
          min={2}
          max={80}
          unit="ms"
          value={v.fade}
          neutral={d.fade}
          change={(fade) => setEffect({ ...v, fade })}
        />
        <p>
          Teal marks breaths. Lower sensitivity if you hear words in the removed sound. Both channels fade together.
        </p>
      </>
    );
  }
  const neutral = defaults[v.kind];
  return (
    <>
      <Slider
        name="Reduction"
        min={0}
        max={30}
        step={0.5}
        unit="dB"
        value={v.reduction}
        neutral={neutral.reduction}
        change={(reduction) => setEffect({ ...v, reduction })}
      />
      <Slider
        name="Sensitivity"
        min={0}
        max={100}
        unit="%"
        value={v.sensitivity}
        neutral={neutral.sensitivity}
        change={(sensitivity) => setEffect({ ...v, sensitivity })}
      />
      {v.kind === 'dereverb' ? (
        <>
          <Slider
            name="Room decay (RT60)"
            min={150}
            max={4000}
            step={10}
            log
            unit="ms"
            value={v.decay}
            neutral={defaults.dereverb.decay}
            change={(decay) => setEffect({ ...v, decay })}
          />
          <Slider
            name="Keep early sound"
            min={15}
            max={150}
            unit="ms"
            value={v.early}
            neutral={defaults.dereverb.early}
            change={(early) => setEffect({ ...v, early })}
          />
          <p>
            Match the decay to the room. Increase early sound to keep more of each attack. Teal marks reduced tails.
          </p>
        </>
      ) : (
        <>
          <Slider
            name="Frequency limit"
            min={80}
            max={700}
            unit="Hz"
            value={v.frequency}
            neutral={defaults.dewind.frequency}
            change={(frequency) => setEffect({ ...v, frequency })}
          />
          <Slider
            name="Protect pitched bass"
            min={0}
            max={100}
            unit="%"
            value={v.protection}
            neutral={defaults.dewind.protection}
            change={(protection) => setEffect({ ...v, protection })}
          />
          <p>Teal marks wind and mic rumble. Lower the frequency limit if the voice loses warmth.</p>
        </>
      )}
    </>
  );
}
