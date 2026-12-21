import { useAppStore } from '../../store';
import { defaultMic, neutral, type Microphone, type HardwareReadings } from '../../lib/listening/hardware';
import { micFamilies, microphones, micFor, type MicProfile } from '../../lib/listening/micProfiles';
import { micPath, micPreset, micSource, swapMics, placement, polarPower } from '../../lib/listening/microphones';
import { Pick, blue, teal, ochre } from './ListeningPlot';
import { CharacterControls, ResponsePanel, OutputControls } from './HardwarePanel';
import { Slider } from './Controls';

const colors: Record<MicProfile['color'], string> = {
  clean: 'Low distortion',
  fet: 'Solid state',
  iron: 'Transformer',
  tube: 'Tube',
  vintage: 'Vintage iron',
  bullet: 'Asymmetric',
};
const sources: [string, string][] = [
  [neutral, 'Unknown / flat'],
  ...microphones
    .filter((m) => m.name !== neutral)
    .map((m) => m.name)
    .sort()
    .map((name) => [name, name] as [string, string]),
];
function point(angle: number, r: number) {
  const a = (angle * Math.PI) / 180;
  return [66 + r * Math.sin(a), 40 - r * Math.cos(a)];
}
function polarCurve(m: MicProfile, hz: number) {
  return Array.from({ length: 121 }, (_, i) => {
    const { axis, loss } = polarPower(m, i * 3, hz);
    const db = 10 * Math.log10(Math.max(0.001, axis * loss));
    return point(i * 3, 35 * (1 + db / 30))
      .map((n) => n.toFixed(1))
      .join(',');
  }).join(' ');
}
function PolarDiagram({ m, angle, distance }: { m: MicProfile; angle: number; distance: number }) {
  const [x, y] = point(angle, 35);
  const offset = placement(m, distance, angle)(100);
  const sign = offset >= 0.05 ? '+' : '';
  return (
    <div className="listen-illustration mic-polar">
      <svg
        role="img"
        aria-label={m.name + ' pickup pattern at 1 and 8 kHz, ' + angle + '° off axis'}
        viewBox="0 0 132 80"
      >
        <g stroke="#dfdcd5" fill="none">
          {[7, 14, 21, 28, 35].map((r) => (
            <circle key={r} cx={66} cy={40} r={r} />
          ))}
          {Array.from({ length: 6 }, (_, i) => {
            const [x1, y1] = point(i * 30, 35),
              [x2, y2] = point(i * 30 + 180, 35);
            return <line key={i} {...{ x1, y1, x2, y2 }} />;
          })}
        </g>
        <text x={4} y={43}>
          90°
        </text>
        <text x={128} y={43} textAnchor="end">
          90°
        </text>
        <polygon points={polarCurve(m, 1000)} fill="#0033b00e" stroke={blue} strokeWidth={1.8} />
        <polygon points={polarCurve(m, 8000)} fill="none" stroke={teal} strokeDasharray="4 2" strokeWidth={1.7} />
        <path d={'M66 40L' + x + ' ' + y} stroke={ochre} strokeWidth={1.6} />
        <circle cx={x} cy={y} r={3.4} fill={ochre} stroke="white" />
      </svg>
      <div>
        <strong>{m.pattern}</strong>
        <span>
          <span style={{ color: blue }}>1 kHz</span> · <span style={{ color: teal }}>8 kHz</span>
        </span>
        <span>
          100 Hz {sign}
          {Number(offset.toFixed(1))} dB
        </span>
      </div>
    </div>
  );
}
function Position({
  v,
  update,
  source = false,
}: {
  v: Microphone;
  update: (patch: Partial<Microphone>) => void;
  source?: boolean;
}) {
  const m = micFor(source ? v.source : v.model);
  if (m.name === neutral) return null;
  const angle = source ? v.sourceAngle : v.angle,
    distance = source ? v.sourceDistance : v.distance;
  const role = source ? 'Source' : 'Target';
  return (
    <>
      <div className="fx-label">{role} placement</div>
      <PolarDiagram m={m} angle={angle} distance={distance} />
      {m.pattern !== 'Omni' && (
        <Slider
          name={role + ' distance'}
          value={distance}
          unit="cm"
          min={3}
          max={200}
          neutral={m.cm}
          log
          change={(value) => update(source ? { sourceDistance: value } : { distance: value })}
        />
      )}
      <Slider
        name={role + ' angle'}
        value={angle}
        unit="°"
        min={0}
        max={90}
        neutral={0}
        change={(value) => update(source ? { sourceAngle: value } : { angle: value })}
      />
    </>
  );
}

export default function MicControls({
  value: v,
  rate,
  report,
  early,
  progress,
}: {
  value: Microphone;
  rate: number;
  report?: HardwareReadings;
  early: boolean;
  progress?: number;
}) {
  const apply = useAppStore.getState().setEffect;
  const update = (patch: Partial<Microphone>) => apply({ ...v, ...patch });
  const path = micPath(v);
  const model = micFor(v.model);
  const family = microphones.filter((m) => m.family === model.family);
  const preset = (model: string) => apply(micPreset(model, v));
  const known = v.source !== neutral;
  const same = v.source === v.model;
  return (
    <>
      <Pick
        name="Source mic"
        value={v.source}
        choices={sources}
        neutral={neutral}
        onChange={(name) => apply(micSource(name, v))}
      />
      <Pick
        name="Family"
        value={model.family}
        choices={micFamilies.map(([id, title]) => [id, title])}
        neutral={micFor(defaultMic.model).family}
        onChange={(id) => preset(microphones.find((m) => m.family === id).name)}
      />
      <Pick
        name="Target mic"
        value={v.model}
        choices={family.map((m) => [m.name, m.name])}
        neutral={family[0].name}
        onChange={preset}
      />
      <p>{same && path.bypass ? 'Source and target match. No mic coloration.' : model.detail}</p>
      <ResponsePanel
        early={early}
        progress={progress}
        v={v}
        update={update}
        rate={rate}
        report={report}
        path={path}
        sourceName={known ? 'Source' : ''}
      />
      <Position v={v} update={update} />
      <Position v={v} update={update} source />
      {known && (
        <div className="fx-buttons">
          <button type="button" onClick={() => apply(swapMics(v))}>
            Swap source and target
          </button>
        </div>
      )}
      <CharacterControls v={v} update={update} path={path} name={colors[model.color]} />
      <OutputControls v={v} update={update} report={report} />
      <div className="fx-buttons">
        <button type="button" onClick={() => apply(micPreset(v.model))}>
          Restore mic preset
        </button>
      </div>
      <details className="listen-reference">
        <summary>About Mic Emulator</summary>
        <p>
          Start with a dry recording. Choose Unknown / flat to skip source correction. Restore limit caps the boost in
          weak source bands. Choose Neutral as the target to hear correction alone.
        </p>
        <p>
          Profiles approximate published curves. Distance models bass buildup near a point source. Omni mics have no
          proximity lift. Each polar plot shows front at the top, 6 dB per ring and the sound direction in orange.
        </p>
        <p>
          Electronics and off-axis response are estimates. Set Character to zero for tone alone. Green marks show
          dynamic gain reduction. Changing mics cannot remove room reflections or recover lost detail.
        </p>
      </details>
    </>
  );
}
