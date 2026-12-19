import models, { simd } from 'virtual:stem-assets';
import { dataSize, sizeOf, savedBytes } from '../../lib/stems/download';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Layers, RotateCcw } from 'lucide-react';
import { useAppStore } from '../../store';
import type { PcmAudio } from '../../lib/dsp/pcm';
import { parts, displayOrder, defaultStemModel, flatMix, type StemMix, type StemModel } from '../../lib/stems/mix';
import { clearSeparation, separated, separationError, startSeparation, useSeparation } from '../../lib/stems/session';
import { openStemTabs } from '../../lib/stems/tabs';
import { parameterReset } from '../parameterReset';
import { Slider } from './Controls';

type Job = NonNullable<ReturnType<typeof useSeparation.getState>['job']>;
const modelName = { lite: 'Xpectrum Lite', umx: 'Open-Unmix HQ', scnet: 'SCNet' };
const choices: Record<StemModel, string> = { lite: 'Lite', umx: 'Fast', scnet: 'Detail' };
const description = {
  lite: 'Quickest estimates. More bleed between parts.',
  umx: 'Better isolation with moderate memory use.',
  scnet: 'Best isolation. Needs more time and memory.',
};
function clock(seconds: number) {
  const whole = Math.floor(seconds);
  return Math.floor(whole / 60) + ':' + String(whole % 60).padStart(2, '0');
}
function JobStatus({ job, here }: { job: Job; here: boolean }) {
  const [now, tick] = useState(() => performance.now());
  useEffect(() => {
    const interval = window.setInterval(() => tick(performance.now()), 1000);
    return () => clearInterval(interval);
  }, []);
  const { stage, fraction, section, sectionEnd, sections, transfer, eta } = job;
  const elapsed = Math.max(0, (Math.max(now, job.lastChange ?? 0) - job.started) / 1000);
  const pending = transfer?.pending;
  const waiting = pending && now - job.lastChange > 3000;
  const countdown = waiting ? Math.max(1, Math.ceil((pending.deadline - now) / 1000)) : 0;
  const label = waiting ? 'Waiting for network' : transfer?.retrying ? 'Retrying ' + transfer.retrying : stage;
  const value = fraction === undefined ? '' : fraction < 0.01 ? '<1%' : Math.floor(fraction * 100) + '%';
  const detail = transfer
    ? dataSize(transfer.received) + ' of ' + dataSize(transfer.total)
    : section
      ? (sectionEnd > section ? 'Sections ' + section + '–' + sectionEnd : 'Section ' + section) + ' of ' + sections
      : modelName[job.model];
  const speed = transfer && elapsed >= 1.5 && (transfer.received - transfer.saved) / elapsed;
  const remaining = speed > 0 ? Math.ceil((transfer.total - transfer.received) / speed) : 0;
  return (
    <div className="stem-progress fx-report">
      {!here && <p>Working on another track</p>}
      <div className="stem-title">
        <strong role="status">{label}</strong>
        <b>{value}</b>
      </div>
      <progress aria-label={label} value={fraction} max={1} />
      <div className="stem-title">
        <span>{detail}</span>
        <span>{clock(elapsed)} elapsed</span>
      </div>
      {waiting ? (
        <p>
          {pending.name} · {pending.retry ? 'Final attempt ends in ' : 'Automatic retry in '}
          {countdown} s
        </p>
      ) : (
        remaining > 0 &&
        !transfer.retrying && (
          <p>
            {dataSize(speed)}/s · About {clock(remaining)} left
          </p>
        )
      )}
      {transfer?.saved > 0 && transfer.saved < transfer.total && <p>{dataSize(transfer.saved)} from this device</p>}
      {section && <p>{eta > 1 ? 'About ' + clock(Math.ceil(eta)) + ' left · ' : ''}Keep this tab open.</p>}
    </div>
  );
}
function ModelInfo({ model }: { model: StemMix['model'] }) {
  const files = models[model];
  const size = sizeOf(files);
  const [hint, setSaved] = useState<{ model: string; bytes: number }>(null);
  const saved = hint?.model === model ? hint.bytes : 0;
  useEffect(() => {
    let active = true;
    void savedBytes(files).then((bytes) => {
      if (active) setSaved({ model, bytes });
    });
    return () => {
      active = false;
    };
  }, [files, model]);
  return (
    <div className="fx-report stem-info">
      <div className="stem-title">
        <strong>{modelName[model]}</strong>
        <b title={size.toLocaleString() + ' bytes'}>{dataSize(size)} total</b>
      </div>
      <p>
        {dataSize(size - files[0].size)} model + {dataSize(files[0].size)} engine
      </p>
      <p>{description[model]}</p>
      <div className="stem-cache">
        {hint?.model !== model
          ? 'Checking saved files…'
          : saved === size
            ? 'Saved on this device'
            : saved > 0
              ? dataSize(size - saved) + ' to download'
              : 'Downloads on first use'}
      </div>
    </div>
  );
}

export function StemControls({
  audio,
  mix,
  actions,
  close,
}: {
  audio: PcmAudio;
  mix: StemMix;
  actions: ReactNode;
  close: () => void;
}) {
  const supported = typeof Worker === 'function' && typeof WebAssembly === 'object';
  const busy = useAppStore((s) => s.isProcessing);
  const job = useSeparation((s) => s.job);
  const [selection, setSelection] = useState(displayOrder);
  const [gain, setGain] = useState(false);
  const [progress, setProgress] = useState<number>(null);
  const [error, setError] = useState('');
  const task = useRef<AbortController>(null);
  useEffect(() => () => task.current?.abort(), []);
  const openTabs = async () => {
    if (task.current) return;
    const controller = (task.current = new AbortController());
    setError('');
    setProgress(0);
    try {
      await openStemTabs(mix, selection, gain, controller.signal, (v) => setProgress(Math.round(v * 100)));
      if (!controller.signal.aborted) close();
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'Could not create tabs.');
    } finally {
      setProgress(null);
      task.current = null;
    }
  };

  const data = separated(audio, mix.model);
  const failure = separationError(audio, mix.model);
  const update = useAppStore.getState().setEffect;
  const model = mix.model;
  const run = job?.source === audio;
  function toggle(field: 'mute' | 'solo', stem: number, reset = false) {
    update({ ...mix, [field]: mix[field].map((v, i) => (stem === i ? !reset && !v : v)) });
  }
  return (
    <>
      <fieldset className="stem-controls" disabled={busy && !run}>
        <div
          className="fx-segment"
          role="group"
          aria-label="Separation model"
          {...parameterReset(() => {
            if (!job) update({ ...mix, model: defaultStemModel });
          })}
        >
          {(Object.keys(choices) as StemModel[]).map((key) => (
            <button
              key={key}
              disabled={!!job || (key === 'scnet' && !simd)}
              aria-pressed={model === key}
              onClick={() => update({ ...mix, model: key })}
            >
              {choices[key]}
            </button>
          ))}
        </div>
        {!data ? (
          <>
            {job ? (
              <>
                <JobStatus job={job} here={run} />
                <div className="fx-buttons">
                  <button onClick={job.cancel}>Cancel separation</button>
                </div>
              </>
            ) : (
              <>
                <ModelInfo model={model} />
                {!supported ? (
                  <p role="alert" className="fx-caution">
                    This browser needs Web Workers and WebAssembly enabled for separation.
                  </p>
                ) : (
                  !simd && <p>Using compatibility mode. Detail needs a browser with WebAssembly SIMD.</p>
                )}
                {failure && (
                  <p role="alert" className="fx-caution">
                    {failure}
                  </p>
                )}
                <div className="fx-buttons">
                  <button
                    className="fx-apply"
                    disabled={!supported || (!simd && model === 'scnet')}
                    onClick={() => void startSeparation(audio, model, models[model])}
                  >
                    <Layers size={16} /> Separate stems
                  </button>
                </div>
                <p>Vocals, drums, bass and other instruments. Audio stays on this device.</p>
              </>
            )}
          </>
        ) : (
          <>
            <div className="stem-title">
              <span className="fx-label">Mix · {modelName[model]}</span>
              <button onClick={() => update(flatMix(model))}>
                <RotateCcw size={13} />
                Reset mix
              </button>
            </div>
            {displayOrder.map((stem) => (
              <div
                key={stem}
                className="stem-part"
                data-muted={mix.mute[stem] || (mix.solo.some(Boolean) && !mix.solo[stem])}
              >
                <div className="stem-switches fx-buttons">
                  {(['mute', 'solo'] as const).map((field) => {
                    const label = (field === 'mute' ? 'Mute ' : 'Solo ') + parts[stem];
                    return (
                      <button
                        key={field}
                        aria-label={label}
                        title={label}
                        aria-pressed={mix[field][stem]}
                        {...parameterReset(() => toggle(field, stem, true))}
                        onClick={() => toggle(field, stem)}
                      >
                        {field === 'mute' ? 'M' : 'S'}
                      </button>
                    );
                  })}
                </div>
                <Slider
                  name={parts[stem]}
                  min={-60}
                  max={18}
                  unit="dB"
                  step={0.1}
                  value={mix.gains[stem]}
                  neutral={0}
                  change={(value) => update({ ...mix, gains: mix.gains.map((v, i) => (stem === i ? value : v)) })}
                />
              </div>
            ))}
            <p>Apply mix writes the audible balance, including mute and solo, to this track. You can undo it.</p>
          </>
        )}
      </fieldset>
      {data && progress === null && actions}
      {data && (
        <fieldset disabled={busy} className="stem-tabs">
          <div className="fx-label">Separate tabs</div>
          <div className="stem-checks">
            {displayOrder.map((i) => (
              <label className="gate-check" key={i}>
                <input
                  type="checkbox"
                  aria-label={'Extract ' + parts[i]}
                  checked={selection.includes(i)}
                  onChange={() =>
                    setSelection(
                      displayOrder.filter((j) => (j === i ? !selection.includes(j) : selection.includes(j))),
                    )
                  }
                />
                {parts[i]}
              </label>
            ))}
          </div>
          <label className="gate-check" {...parameterReset(() => setGain(false))}>
            <input type="checkbox" checked={gain} onChange={(e) => setGain(e.target.checked)} />
            Include gain changes
          </label>
          <div className="fx-buttons">
            <button disabled={!selection.length} onClick={openTabs}>
              <Layers size={15} /> Open as tabs ({selection.length})
            </button>
          </div>
          <p>Each tab can be edited or exported. Mute and solo are ignored. The original stays open.</p>
          <button className="stem-clear" onClick={() => clearSeparation(audio)}>
            Clear separated stems
          </button>
        </fieldset>
      )}
      {progress !== null && (
        <div className="fx-buttons">
          <span role="status">Creating tabs · {progress}%</span>
          <button onClick={() => task.current?.abort()}>Cancel</button>
        </div>
      )}
      {error && (
        <p role="alert" className="fx-caution">
          {error}
        </p>
      )}
      <a className="stem-credits" target="_blank" rel="noopener" href="/models/NOTICES.txt">
        Model credits and licenses
      </a>
    </>
  );
}
