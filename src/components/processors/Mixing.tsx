import { useAppStore } from '../../store';
import type { Mixing as Mix } from '../../lib/processors/mixing';
import { parameterReset } from '../parameterReset';
import { Slider } from './Controls';

export function Mixing({ value: v, rate, mono }: { value: Mix; rate: number; mono: boolean }) {
  const update = (patch: Partial<Mix>) => useAppStore.getState().setEffect({ ...v, ...patch });
  const max = Math.floor(rate / 10);
  const delay = (n: number) => update({ delay: Math.max(-max, Math.min(max, Math.round(n))) });
  const ms = Number(((1000 * v.delay) / rate).toFixed(3));
  const trim = (key: 'left' | 'right' | 'mid' | 'side', name: string) => (
    <Slider
      name={name}
      unit="dB"
      min={-60}
      max={18}
      step={0.1}
      value={v[key]}
      neutral={0}
      change={(n) => update({ [key]: n })}
    />
  );
  return (
    <>
      {mono ? (
        <p>Creates two channels from this mono recording.</p>
      ) : (
        <>
          <div className="fx-label">Match channel levels</div>
          <div
            className="fx-segment"
            role="group"
            aria-label="Match channel levels"
            {...parameterReset(() => update({ match: 'off' }))}
          >
            {(['off', 'track', 'adaptive'] as const).map((match, i) => (
              <button key={match} aria-pressed={v.match === match} onClick={() => update({ match })}>
                {['Off', 'Track', 'Adaptive'][i]}
              </button>
            ))}
          </div>
          {v.match !== 'off' && (
            <p>
              {v.match === 'track' ? 'Matches RMS across the recording.' : 'Follows changes in RMS over one second.'}{' '}
              Reduces the louder channel by up to 18 dB before trims.
            </p>
          )}
        </>
      )}
      {trim('left', 'Left gain')}
      {trim('right', 'Right gain')}
      <div className="fx-buttons" role="group" aria-label="Channel polarity">
        {(['invertLeft', 'invertRight'] as const).map((key) => (
          <button
            key={key}
            aria-pressed={v[key]}
            title="Reverse signal polarity (180°)"
            {...parameterReset(() => update({ [key]: false }))}
            onClick={() => update({ [key]: !v[key] })}
          >
            <span aria-hidden="true">Ø</span>
            {key === 'invertLeft' ? 'Invert left' : 'Invert right'}
          </button>
        ))}
      </div>
      <div className="fx-label">Channel delay</div>
      <div className="delay-fields">
        <Slider numberOnly name="Samples" min={-max} max={max} value={v.delay} neutral={0} change={delay} />
        <Slider
          numberOnly
          name="ms"
          min={-100}
          max={100}
          step={0.001}
          value={ms}
          neutral={0}
          change={(n) => delay((n * rate) / 1000)}
        />
      </div>
      <div className="fx-control" {...parameterReset(() => delay(0))}>
        <input
          type="range"
          aria-label="Channel delay"
          min={-max}
          max={max}
          value={v.delay}
          aria-valuetext={v.delay + ' samples, ' + ms + ' ms'}
          onChange={(e) => delay(e.target.valueAsNumber)}
        />
        <div className="gate-stats">
          <span>Delay left</span>
          <span>0</span>
          <span>Delay right</span>
        </div>
      </div>
      {v.delay !== 0 && (
        <p>
          {v.delay < 0 ? 'Left' : 'Right'} delayed by {Math.abs(v.delay)} samples. The track extends by {Math.abs(ms)} ms to keep the full tail.
        </p>
      )}
      {!mono && (
        <>
          <div className="fx-label">Mid / Side</div>
          {trim('mid', 'Mid gain')}
          {trim('side', 'Side gain')}
        </>
      )}
    </>
  );
}
