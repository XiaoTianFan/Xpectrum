import { useState } from 'react';
import {
  type Medium,
  type Settings,
  modes,
  defaults,
  grays,
  scales,
  clamp,
  upperLimit,
} from '../../lib/sonify/model';
import { targetDuration, type Target } from '../../lib/sonify/client';
import { parameterReset } from '../parameterReset';

export function NumberBox({
  label,
  value,
  unit = '',
  min,
  max,
  step = 1,
  change,
  disabled = false,
}: {
  label: string;
  value: number;
  unit?: string;
  min: number;
  max: number;
  step?: number;
  change: (value: number) => void;
  disabled?: boolean;
}) {
  const [edit, setEdit] = useState<string>();
  function done() {
    if (edit?.length && Number.isFinite(Number(edit)) && value !== clamp(+edit, min, max))
      change(clamp(+edit, min, max));
    setEdit(undefined);
  }
  return (
    <span className="mts-number">
      <input
        aria-label={label}
        type="number"
        inputMode="decimal"
        min={min}
        max={max}
        step={step}
        value={edit ?? +value.toFixed(3)}
        disabled={disabled}
        onChange={(e) => {
          const text = e.currentTarget.value,
            n = e.currentTarget.valueAsNumber;
          setEdit(text);
          if (Number.isFinite(n) && n >= min && n <= max && n !== value) change(n);
        }}
        onFocus={(e) => e.target.select()}
        onBlur={done}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
        }}
      />
      {unit && <span>{unit}</span>}
    </span>
  );
}

type Props = {
  kind: Medium;
  s: Settings;
  rate: number;
  set: (patch: Partial<Settings>) => void;
  target?: Target;
  resetSeconds: number;
};
type Numbers = { [P in keyof Settings]: Settings[P] extends number ? P : never }[keyof Settings];

export function Parameters({ kind, s, set, rate, target, resetSeconds }: Props) {
  const neutral = defaults(kind);
  neutral.seconds = resetSeconds;
  const upper = upperLimit(rate);
  const wave = s.mapping === 'wave',
    tokens = s.mapping === 'tones' || s.mapping === 'bits';
  const sel = (key: keyof Settings, name: string, values: Record<string, string>) => (
    <label {...parameterReset(() => set({ [key]: neutral[key] }))}>
      {name}
      <select
        aria-label={name}
        value={String(s[key])}
        onChange={(e) => {
          const value = e.target.value;
          if (key === 'mapping') {
            const wide = value === 'print' || value === 'bits';
            const isText = kind === 'text';
            set({
              mapping: value as Settings['mapping'],
              ...(isText ? { low: wide ? 80 : 150, high: Math.min(upper, wide ? 8000 : 1800) } : {}),
              ...(value === 'wave' ? { low: 20, high: Math.min(upper, Math.max(8000, s.high)) } : {}),
              ...(wave ? { low: 80 } : {}),
              ...(value === 'motion' ? { invert: false } : {}),
            });
          } else set({ [key]: key === 'tile' ? Number(value) : value });
        }}
      >
        {Object.entries(values).map(([id, label]) => (
          <option key={id} value={id}>
            {label}
          </option>
        ))}
      </select>
    </label>
  );
  const slider = (key: Numbers, name: string, min: number, max: number, step: number, unit = '', log = false) => {
    const value = s[key];
    const change = (n: number) => set({ [key]: key === 'bands' ? Math.round(n) : n });
    const position = log ? Math.log(value / min) / Math.log(max / min) : value;
    const fraction = log ? position : (value - min) / (max - min);
    return (
      <div className="mts-slider" {...parameterReset(() => change(neutral[key]))}>
        <label>
          {name}
          <input
            type="range"
            min={log ? 0 : min}
            max={log ? 1 : max}
            step={log ? 0.001 : step}
            value={position}
            style={{ backgroundSize: fraction * 100 + '% 4px, 100% 4px' }}
            aria-valuetext={value + unit}
            onChange={(e) => {
              const n = e.target.valueAsNumber;
              change(log ? clamp(+(min * (max / min) ** n).toFixed(2), min, max) : n);
            }}
          />
        </label>
        <NumberBox label={name + ' value'} {...{ unit, min, max, step, value, change }} />
      </div>
    );
  };
  const summary = Object.entries(modes[kind]).find(([key]) => key === s.mapping)?.[1][1];
  const definitions = Object.fromEntries(Object.entries(modes[kind]).map(([key, v]) => [key, v[0]]));
  return (
    <div className="mts-controls">
      <div>
        {sel('mapping', 'Mapping', definitions)}
        <p>{summary}</p>
      </div>
      <div className="mts-pair">
        {kind === 'image' && sel('gray', 'Grayscale', grays)}
        {s.mapping === 'tones' && sel('unit', 'Split into', { word: 'Words', grapheme: 'Characters' })}
        {s.mapping === 'print' && sel('weight', 'Ink', { regular: 'Regular', bold: 'Bold' })}
        {wave ? (
          <div className="mts-setting" {...parameterReset(() => set({ fundamental: neutral.fundamental }))}>
            Fundamental
            <NumberBox
              label="Fundamental"
              value={s.fundamental}
              min={20}
              max={Math.min(1000, s.high - 1)}
              unit="Hz"
              change={(fundamental) => set({ fundamental })}
            />
          </div>
        ) : (
          sel('scale', 'Scale', scales)
        )}
      </div>
      {s.mapping === 'fft' && (
        <div className="mts-pair">
          {sel('tile', 'FFT window', { '32': '32 × 32', '64': '64 × 64', '128': '128 × 128' })}
          {sel('focus', 'Texture', { all: 'All directions', horizontal: 'Horizontal', vertical: 'Vertical' })}
        </div>
      )}
      <div
        className="mts-setting"
        {...parameterReset(() => set({ low: wave ? 20 : neutral.low, high: Math.min(upper, neutral.high) }))}
      >
        {wave ? 'Upper limit' : 'Frequency range'}
        <div className="mts-pair">
          {!wave && (
            <>
              <NumberBox
                label="Lowest frequency"
                min={20}
                max={s.high - 20}
                value={s.low}
                unit="Hz"
                change={(low) => set({ low })}
              />
              <span aria-hidden="true">–</span>
            </>
          )}
          <NumberBox
            label="Highest frequency"
            min={wave ? Math.max(40, s.fundamental + 1) : s.low + 20}
            max={upper}
            value={s.high}
            unit="Hz"
            change={(high) => set({ high })}
          />
        </div>
      </div>
      {target ? (
        <div className="mts-target">
          <strong>
            {target.regions.length ? (target.inverted ? 'Inverted selection' : 'Selection') : 'Whole recording'} ·{' '}
            {+targetDuration(target).toFixed(3)} s
          </strong>
          <span>{target.source.sourceFileName}</span>
        </div>
      ) : (
        slider('seconds', 'Duration', 0.1, 300, 0.01, 's', true)
      )}
      {s.mapping === 'motion' && slider('threshold', 'Motion threshold', 0, 50, 0.1, '%')}
      {s.mapping === 'slit' && slider('slit', 'Slice position', 0, 100, 0.5, '%')}
      {tokens ? slider('decay', 'Decay', 0, 100, 1, '%') : slider('contrast', 'Contrast', 0.2, 4, 0.05)}
      {s.output !== 'mask' && target?.source.channels !== 1 && slider('width', 'Stereo width', 0, 100, 1, '%')}
      {s.output === 'layer' && slider('level', 'Layer gain', -60, 6, 0.5, 'dB')}
      {s.output === 'mask' && (
        <>
          {slider('depth', 'Mask depth', 0, 80, 1, 'dB')}
          <p>Dark areas attenuate the recording. Bright areas and frequencies outside the range stay intact.</p>
        </>
      )}
      {!tokens && (
        <label {...parameterReset(() => set({ invert: false }))}>
          <input type="checkbox" checked={s.invert} onChange={(e) => set({ invert: e.target.checked })} />
          {s.mapping === 'motion'
            ? 'Invert motion'
            : s.mapping === 'fft'
              ? 'Invert texture'
              : s.mapping === 'wave'
                ? 'Invert waveform'
                : s.mapping === 'edges'
                  ? 'Invert edges'
                  : s.mapping === 'hue'
                    ? 'Invert color energy'
                    : 'Invert brightness'}
        </label>
      )}
      {!wave && kind !== 'text' && (
        <>
          <label {...parameterReset(() => set({ trace: false }))}>
            <input type="checkbox" checked={s.trace} onChange={(e) => set({ trace: e.target.checked })} />
            Trace as tones
          </label>
          {s.trace && (
            <div>
              {slider('bands', 'Voices', 1, 8, 1)}
              <p>Each voice follows the brightest part of its frequency band.</p>
            </div>
          )}
        </>
      )}
    </div>
  );
}
