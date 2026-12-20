import type { Tools } from '../../lib/processors/model';
import { useAppStore } from '../../store';
import { Slider } from './Controls';

export function Cleanup({ value: v }: { value: Tools['dereverb' | 'dewind'] }) {
  const { setEffect } = useAppStore.getState();
  const defaults = useAppStore.getInitialState().trackTools;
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
