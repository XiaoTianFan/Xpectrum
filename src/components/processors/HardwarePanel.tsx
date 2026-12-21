import { parameterReset } from '../parameterReset';
import { Slider } from './Controls';
import { blue, teal, ochre, ListeningPlot } from './ListeningPlot';
import type { AcousticPath, Dynamics, HardwareReadings, Output } from '../../lib/listening/hardware';
import { clamp, logAxis, ratio } from '../../lib/listening/response';
import { compressionDb, harmonicCurve } from '../../lib/listening/character';

export function Setting({
  name,
  value,
  neutral = false,
  set,
}: {
  name: string;
  value: boolean;
  neutral?: boolean;
  set: (on: boolean) => void;
}) {
  return (
    <button
      type="button"
      className="listen-switch"
      role="switch"
      aria-checked={value}
      {...parameterReset(() => set(neutral))}
      onClick={() => set(!value)}
    >
      {name}
      <i aria-hidden="true" />
    </button>
  );
}
type Controls = { v: Output; update: (settings: Partial<Output>) => void };
const number = (v: number) => (Number.isFinite(v) ? v.toFixed(1) : '—');
export function ResponsePanel({
  rate,
  path,
  sourceName,
  report,
  early,
  progress,
  v,
  update,
}: Controls & {
  rate: number;
  path: AcousticPath;
  sourceName: string;
  early: boolean;
  progress?: number;
  report?: HardwareReadings;
}) {
  const frequencies = logAxis(rate);
  const applied = frequencies.map(path.tone),
    target = frequencies.map(path.target);
  const curves = [{ name: 'Applied', ink: teal, values: applied, dash: false }];
  if (target.some((gain, i) => Math.abs(applied[i] - gain) > 0.06)) {
    curves.unshift({ name: 'Target', ink: blue, values: target, dash: true });
  }
  if (sourceName) curves.unshift({ name: sourceName, ink: ochre, values: frequencies.map(path.source), dash: true });
  const min = Math.min(...curves.flatMap((c) => c.values));
  const max = Math.max(...curves.flatMap((c) => c.values));
  const ticks =
    min < -64
      ? [20, 0, -20, -40, -60, -80, -100]
      : max > 16
        ? [24, 12, 0, -12, -24, -36, -48, -60, -72]
        : min < -25
          ? [16, 0, -16, -32, -48, -64]
          : min < -13
            ? [16, 8, 0, -8, -16, -24]
            : [16, 8, 0, -8, -16];
  return (
    <>
      <ListeningPlot
        label="Tone response"
        hz={frequencies}
        curves={curves}
        ticks={ticks}
        footer={path.stage ? 'Tone · dB before space and output gain' : 'Tone · dB before color and output gain'}
      />
      {!report && progress !== undefined ? (
        <div className="listen-progress listen-processing" role="status">
          <span>
            {early ? 'Preview ready · Rendering track' : v.match ? 'Measuring loudness match' : 'Rendering preview'}
            {progress ? ' · ' + progress + '%' : '…'}
          </span>
          <progress aria-label="Rendering track" value={progress} max={100} />
        </div>
      ) : (
        <div className="listen-stats" role="group" aria-label="Emulation levels">
          <span>
            Input LUFS<b>{number(report?.input)}</b>
          </span>
          <span>
            Output LUFS<b>{number(report?.output)}</b>
          </span>
          <span>
            Reduction<b>{report ? number(report.reduction) + ' dB' : '—'}</b>
          </span>
        </div>
      )}
      <Slider
        name="Amount"
        value={v.amount}
        unit="%"
        min={0}
        max={100}
        neutral={100}
        change={(amount) => update({ amount })}
      />
      {sourceName && (
        <Slider
          name="Restore limit"
          value={v.recovery}
          unit="dB"
          min={0}
          max={12}
          step={0.5}
          neutral={6}
          change={(recovery) => update({ recovery })}
        />
      )}
    </>
  );
}

function LevelCurve({ v, d, name }: { v: Output; d: Dynamics; name?: string }) {
  const amount = (v.amount * v.character) / 1e4;
  const { run } = harmonicCurve(d, v.drive, amount);
  const points = Array.from({ length: 101 }, (_, k) => {
    const db = -48 + 0.54 * k;
    const x = ratio(db - compressionDb(db, d, v.drive, amount));
    const y = 20 * Math.log10(Math.max(1e-6, x + run(x)));
    return (14 + 1.05 * k).toFixed(2) + ',' + (66 - clamp(y + 48, 0, 54)).toFixed(2);
  });
  const at = d.threshold - v.drive;
  const slope = (1 - 1 / d.ratio) * amount;
  const ratioLabel = slope >= 1 ? 'Limit' : Number((1 / (1 - slope)).toFixed(2)) + '∶1';
  return (
    <div className="listen-illustration">
      <svg viewBox="0 0 132 80" aria-label="Steady input and output level curve" role="img">
        <path d="M14 12V66H119M14 39H119M66 12V66M119 66V12H14" stroke="#dfdcd5" fill="none" />
        <path d="M14 66L119 12" stroke="#948c80" strokeDasharray="3 2" fill="none" />
        <polyline points={points.join(' ')} stroke={blue} strokeWidth="2" fill="none" />
        <text x="13" y="77">
          −48
        </text>
        <text x="120" y="77" textAnchor="end">
          +6
        </text>
        <text x="66" y="77" textAnchor="middle">
          Input dBFS
        </text>
      </svg>
      <div>
        <strong>
          {name ??
            (d.shape === 'diode'
              ? 'Asymmetric'
              : d.shape === 'soft'
                ? 'Soft knee'
                : d.shape === 'tape'
                  ? 'Tape'
                  : 'Tube')}
        </strong>
        <span>
          {!amount
            ? 'Bypassed'
            : d.ratio > 1
              ? ratioLabel + ' at ' + Number(at.toFixed(1)) + ' dBFS'
              : 'Harmonic color'}
        </span>
        <span>{d.ratio > 1 ? 'A/R ' + d.attack + ' / ' + d.release + ' ms' : 'Level dependent'}</span>
      </div>
    </div>
  );
}

export function CharacterControls({ v, update, path, name }: Controls & { path: AcousticPath; name?: string }) {
  const d = path.nonlinear;
  return d ? (
    <>
      <div className="fx-label">Dynamics & color</div>
      <LevelCurve d={d} v={v} name={name} />
      <Slider
        name="Character"
        value={v.character}
        unit="%"
        min={0}
        max={150}
        neutral={100}
        change={(character) => update({ character })}
      />
      <Slider
        name="Drive"
        value={v.drive}
        unit="dB"
        min={-18}
        max={18}
        step={0.5}
        neutral={0}
        change={(drive) => update({ drive })}
      />
    </>
  ) : null;
}
export function OutputControls({ v, update, report }: Controls & { report?: HardwareReadings }) {
  return (
    <>
      <div className="fx-label">Output</div>
      <Setting name="Match input loudness" value={v.match} set={(match) => update({ match })} />
      {v.match && (
        <p>
          {report
            ? Number.isFinite(report.input) && Number.isFinite(report.output)
              ? 'Matched ' +
                (report.gain - v.trim > 0 ? '+' : '') +
                number(report.gain - v.trim) +
                ' dB · up to 12 dB before trim.'
              : 'Too short or quiet to match.'
            : 'Checking integrated loudness…'}
        </p>
      )}
      <Slider
        name="Output trim"
        value={v.trim}
        unit="dB"
        min={-24}
        max={12}
        step={0.1}
        neutral={0}
        change={(trim) => update({ trim })}
      />
    </>
  );
}
