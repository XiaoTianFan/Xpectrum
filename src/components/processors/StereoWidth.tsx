import { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { useAppStore } from '../../store';
import { parameterReset } from '../parameterReset';
import type { Image } from '../../lib/processors/dynamics';
import { defaultWidths } from '../../lib/processors/stereoWidth';
import { SpectrumKey } from './LiveSpectrum';
import { BandEditor } from './BandEditor';
import { Slider } from './Controls';

export function StereoWidth({ value, rate, mono }: { value: Image; rate: number; mono: boolean }) {
  const selection = useState(0);
  const { bands, advanced } = value;
  const set = useAppStore.getState().setEffect;
  function toggle(on: boolean) {
    set({ ...value, advanced: on, bands: bands.length ? bands : defaultWidths(rate, value.width) });
  }
  return (
    <>
      {!mono && !advanced && (
        <Slider
          name="Stereo width"
          unit="%"
          min={0}
          max={200}
          value={value.width}
          neutral={100}
          change={(width) => set({ ...value, width })}
        />
      )}
      <button
        className="width-toggle"
        aria-expanded={advanced}
        aria-label="Advanced width"
        {...parameterReset(() => toggle(false))}
        onClick={() => toggle(!advanced)}
      >
        Advanced width {advanced && <SpectrumKey />} <ChevronDown size={16} />
      </button>
      {advanced && (
        <BandEditor
          selection={selection}
          bands={bands.map(({ width, ...band }) => ({ ...band, amount: width }))}
          rate={rate}
          change={(next) => set({ ...value, bands: next.map(({ amount, ...band }) => ({ ...band, width: amount })) })}
          reset={() => set({ ...value, bands: defaultWidths(rate) })}
        />
      )}
    </>
  );
}
