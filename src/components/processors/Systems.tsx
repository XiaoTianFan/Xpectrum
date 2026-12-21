import { useAppStore } from '../../store';
import { ears } from '../../lib/listening/ears';
import { neutral, defaultSystems, type Systems, type Angle, type HardwareReadings } from '../../lib/listening/hardware';
import { systems, families, headsets, systemFor, systemPath, systemPreset } from '../../lib/listening/systems';
import { Pick, teal, blue } from './ListeningPlot';
import { Slider } from './Controls';
import { CharacterControls, ResponsePanel, OutputControls, Setting } from './HardwarePanel';

const angles = Object.keys(ears).map((n) => Number(n) as Angle);
function StageView({ v, mono }: { v: Systems; mono: boolean }) {
  const model = systemFor(v.model);
  const spatial = !mono && v.binaural && model.angle && !!v.width;
  const radians = (v.angle * Math.PI) / 180;
  const far = spatial ? Math.sin(radians) * 53 : 0,
    top = spatial ? 67 - Math.cos(radians) * 53 : 14;
  return (
    <div className="listen-illustration">
      <svg viewBox="0 0 132 80" role="img" aria-label={spatial ? 'Binaural speaker positions' : 'Room reflections'}>
        <path d="M5 78V3H127V78" stroke="#cbc6bb" fill="none" />
        {([-1, 1] as const).map((side) => (
          <g key={side}>
            {!!model.room && v.room > 0 && (
              <path
                d={'M' + (66 + side * far) + ' ' + top + 'L' + (66 + side * 61) + ' 40 66 67'}
                fill="none"
                stroke={teal}
                strokeWidth="1.5"
                strokeDasharray="3 2"
                opacity={Math.min(1, 0.01 * v.room)}
              />
            )}
            <path d={'M' + (66 + side * far) + ' ' + top + 'L66 67'} stroke={blue} strokeWidth="1.6" />
            <g
              transform={
                'translate(' + (66 + side * far) + ' ' + top + ') rotate(' + (spatial ? side * v.angle : 0) + ')'
              }
            >
              <rect x="-6" y="-8" width="12" height="16" rx="2" fill={blue} />
              <circle cy="2" r="3.5" fill="white" />
              <circle cy="-4" r="1.4" fill="white" />
            </g>
          </g>
        ))}
        <circle cx="66" cy="67" r="8" stroke={teal} strokeWidth="2" fill="#fcfbf9" />
        <path d="M55 65v4m22 0v-4M64 59l2-4 2 4" fill="none" stroke={teal} strokeWidth="1.7" />
      </svg>
      <div>
        <strong>{model.room?.name ?? 'Direct'}</strong>
        {spatial && (
          <span>
            ±{v.angle}° · {Math.round(ears[v.angle].us)} µs
          </span>
        )}
        {model.room && <span>{v.room ? model.room.decay + ' s mid RT60' : 'Room off'}</span>}
      </div>
    </div>
  );
}

export default function SystemControls({
  value: v,
  rate,
  mono,
  report,
  early,
  progress,
}: {
  value: Systems;
  rate: number;
  mono: boolean;
  report?: HardwareReadings;
  early: boolean;
  progress?: number;
}) {
  const apply = useAppStore.getState().setEffect;
  const update = (patch: Partial<Systems>) => apply({ ...v, ...patch });
  const model = systemFor(v.model);
  const path = systemPath(v);
  const preset = (model: string) => apply(systemPreset(model, v));
  const family = systems.filter((s) => s.family === model.family);
  const onHeadphones = v.monitor !== neutral;
  return (
    <>
      <Pick
        name="Family"
        value={model.family}
        choices={families.map(([id, label]) => [id, label])}
        neutral={systemFor(defaultSystems.model).family}
        onChange={(id) => preset(systems.find((s) => s.family === id).name)}
      />
      <Pick
        name="System"
        value={v.model}
        choices={family.map((s) => [s.name, s.name])}
        neutral={family[0].name}
        onChange={preset}
      />
      <p>{model.detail}</p>
      <ResponsePanel
        early={early}
        progress={progress}
        v={v}
        rate={rate}
        path={path}
        sourceName={onHeadphones ? 'Monitor' : ''}
        update={update}
        report={report}
      />
      <Pick
        name="Listening through"
        value={v.monitor}
        choices={[[neutral, neutral], ...headsets.map((s) => [s.name, s.name] as [string, string])]}
        neutral={neutral}
        onChange={(monitor) => update({ monitor })}
      />
      {onHeadphones && (
        <p>
          {v.model === v.monitor
            ? 'Same headphones. No tonal correction.'
            : 'Includes compensation for these headphones. Set Flat reference before applying for other listeners.'}
        </p>
      )}
      {model.room && (
        <>
          <div className="fx-label">Listening space</div>
          <StageView v={v} mono={mono} />
        </>
      )}
      {model.angle && !mono && (
        <>
          <Setting name="Binaural speakers" value={v.binaural} neutral set={(binaural) => update({ binaural })} />
          {v.binaural && (
            <Pick
              name="Angle"
              value={v.angle}
              neutral={model.angle}
              choices={angles.map((n) => [n, '±' + n + '°'])}
              onChange={(angle) => update({ angle })}
            />
          )}
        </>
      )}
      {model.width !== 0 && !mono && (
        <Slider
          name="Stereo width"
          unit="%"
          min={0}
          max={150}
          neutral={model.width ?? 100}
          value={v.width}
          change={(width) => update({ width })}
        />
      )}
      {model.room && (
        <Slider
          name="Reflections"
          unit="%"
          min={0}
          max={150}
          neutral={100}
          value={v.room}
          change={(room) => update({ room })}
        />
      )}
      {model.wow && (
        <Slider
          name="Wow & flutter"
          unit="%"
          min={0}
          max={150}
          neutral={100}
          value={v.motion}
          change={(motion) => update({ motion })}
        />
      )}
      <CharacterControls v={v} update={update} path={path} />
      <OutputControls v={v} update={update} report={report} />
      <div className="fx-buttons">
        <button onClick={() => apply(systemPreset(v.model))}>Restore system preset</button>
      </div>
      <details className="listen-reference">
        <summary>About Sound Systems</summary>
        <p>
          Use Flat reference for neutral monitors. For headphones, choose the pair you wear to compensate for their
          tone. Restore limit caps the boost in weak bands.
        </p>
        <p>
          Binaural speakers use KEMAR measurements for listening on headphones. Turn this off on speakers. Reflections
          simulate the space. Audio keeps its original duration and channel count.
        </p>
        <p>
          Profiles approximate devices. Headphone curves use AutoEq measurements. Dynamics and rooms are modeled. Green
          marks show gain reduction where active.
        </p>
      </details>
    </>
  );
}
