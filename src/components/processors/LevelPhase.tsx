import { useAppStore } from '../../store';
import type { Normalize, Phase } from '../../lib/processors/levelPhase';
import { parameterReset } from '../parameterReset';
import { Slider } from './Controls';

export function LevelPhase({
  effect: v,
  channels,
  angles,
}: {
  effect: Normalize | Phase;
  channels: number;
  angles?: number[];
}) {
  const set = useAppStore.getState().setEffect;
  if (v.kind === 'normalize')
    return (
      <>
        <div className="fx-segment" {...parameterReset(() => set({ ...v, truePeak: false }))}>
          {['Sample peak', 'True peak'].map((label, i) => (
            <button key={label} aria-pressed={v.truePeak === !!i} onClick={() => set({ ...v, truePeak: !!i })}>
              {label}
            </button>
          ))}
        </div>
        <Slider
          name="Target peak"
          unit={v.truePeak ? 'dBTP' : 'dBFS'}
          value={v.target}
          neutral={-1}
          min={-48}
          max={0}
          step={0.1}
          change={(target) => set({ ...v, target })}
        />
        <p>Apply one gain to all channels, keeping the dynamics intact.</p>
      </>
    );
  const update = (patch: Partial<Phase>) => set({ ...v, ...patch });
  const count = v.source === false ? Math.min(2, channels) : channels;
  const manual = () => update({ auto: false, angles: angles ?? v.angles });
  return (
    <>
      <div className="fx-segment" {...parameterReset(() => update({ auto: true }))}>
        <button aria-pressed={v.auto} onClick={() => update({ auto: true })}>
          Auto
        </button>
        <button aria-pressed={!v.auto} onClick={() => v.auto && manual()}>
          Manual
        </button>
      </div>
      {channels > 2 && (
        <>
          <label className="gate-check" {...parameterReset(() => update({ source: true }))}>
            <input
              type="checkbox"
              checked={v.source !== false}
              onChange={(e) => update({ source: e.target.checked })}
            />{' '}
            Rotate {channels} source channels
          </label>
          <p>
            Output is stereo.{count > 2 ? ' Rotate before mixing.' : ' Rotate after mixing.'}
            {channels >= 6 ? ' LFE is omitted.' : ''}
          </p>
        </>
      )}
      {channels > 1 && (
        <label className="gate-check" {...parameterReset(() => update({ linked: true }))}>
          <input type="checkbox" checked={v.linked} onChange={(e) => update({ linked: e.target.checked })} /> Link
          channels
        </label>
      )}
      {v.auto ? (
        <>
          <p>Find a rotation that balances positive and negative peaks. Switch to Manual to refine the result.</p>
          {angles && (
            <button className="fx-refine" onClick={manual}>
              Fine-tune angles
            </button>
          )}
        </>
      ) : (
        Array.from({ length: v.linked ? 1 : count }, (_, i) =>
          count >= 6 && i === 3 ? null : (
            <div key={i}>
              <Slider
                name={
                  v.linked || channels === 1 ? 'Rotation' : i === 0 ? 'Left' : i === 1 ? 'Right' : 'Channel ' + (i + 1)
                }
                value={v.angles[i] ?? 0}
                min={-180}
                max={180}
                step={0.1}
                neutral={0}
                unit="°"
                change={(angle) =>
                  update({
                    angles: Array.from({ length: channels }, (_, j) =>
                      v.linked || j === i ? angle : (v.angles[j] ?? 0),
                    ),
                  })
                }
              />
            </div>
          ),
        )
      )}
      {channels > 1 && (
        <p>
          {v.linked
            ? 'The same rotation preserves relative phase.'
            : 'Independent rotations can change the stereo image and mono compatibility.'}
        </p>
      )}
    </>
  );
}
