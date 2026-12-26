import type { Track } from '../../lib/console/model';
import { editSample } from './samplerEdit';
import { tapAfterDrag } from './Controls';
import { useState } from 'react';
import { noteName } from '../../lib/console/instrument';
import { finishChange } from '../../lib/console/session';
export const names = Array.from({ length: 12 }, (_, i) => noteName(i + 60).slice(0, -1));
export function Choice<T extends string>({
  label,
  options,
  value,
  update,
  lane,
  automated,
}: {
  label: string;
  lane?: string;
  automated?: boolean;
  value: T;
  options: Record<T, string>;
  update: (value: T) => void;
}) {
  return (
    <label data-lane-key={lane} data-automated={automated}>
      {label}
      <select disabled={automated} value={value} onChange={(e) => update(e.target.value as T)}>
        {Object.entries(options).map(([k, v]) => (
          <option key={k} value={k}>
            {String(v)}
          </option>
        ))}
      </select>
    </label>
  );
}
export function Numeric({
  label,
  value,
  min,
  max,
  step = 1,
  update,
  lane,
  automated,
}: {
  label: string;
  lane?: string;
  automated?: boolean;
  value: number;
  min: number;
  max: number;
  step?: number;
  update: (value: number) => void;
}) {
  const [edit, set] = useState<string>();
  return (
    <label data-lane-key={lane} data-automated={automated}>
      {label}
      <input
        type="number"
        disabled={automated}
        min={min}
        max={max}
        step={step}
        value={edit ?? Number(value.toFixed(5))}
        onFocus={(e) => e.target.select()}
        onChange={(e) => {
          const n = e.target.valueAsNumber;
          set(e.target.value);
          if (n >= min && n <= max && (step !== 1 || Number.isInteger(n))) update(n);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
        }}
        onBlur={() => {
          set(undefined);
          finishChange();
        }}
      />
    </label>
  );
}

export function PitchedRoute({ track }: { track: Track }) {
  if (track.instrument.sampler?.mode !== 'slices') return null;
  return (
    <div className="sparks-route">
      <span>Only mapped slice pads will sound. Use Chromatic to pitch the sample across the keyboard.</span>
      <button
        className="utility-button"
        onTouchStart={tapAfterDrag}
        onClick={() => editSample(track, { mode: 'keys', trigger: 'gate' }, undefined, 'Play chromatically')}
      >
        Use Chromatic
      </button>
    </div>
  );
}
