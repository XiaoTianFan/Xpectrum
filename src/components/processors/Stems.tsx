import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Layers, RotateCcw } from 'lucide-react';
import { useAppStore } from '../../store';
import type { PcmAudio } from '../../lib/dsp/pcm';
import { parts, displayOrder, flatMix, type StemMix } from '../../lib/stems/mix';
import { clearSeparation, separated, separationError, startSeparation, useSeparation } from '../../lib/stems/session';
import { openStemTabs } from '../../lib/stems/tabs';
import { parameterReset } from '../parameterReset';
import { Slider } from './Controls';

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
  const failure = separationError(audio);
  const update = useAppStore.getState().setEffect;
  const model = mix.model;
  const fast = model === 'umx';
  const run = job?.source === audio;
  function toggle(field: 'mute' | 'solo', stem: number, reset = false) {
    update({ ...mix, [field]: mix[field].map((v, i) => (stem === i ? !reset && !v : v)) });
  }
  return (
    <>
      <fieldset disabled={busy}>
        <div
          className="fx-segment"
          role="group"
          aria-label="Separation model"
          {...parameterReset(() => {
            if (!job) update({ ...mix, model: 'umx' });
          })}
        >
          <button disabled={!!job} aria-pressed={fast} onClick={() => update({ ...mix, model: 'umx' })}>
            Fast
          </button>
          <button disabled={!!job} aria-pressed={!fast} onClick={() => update({ ...mix, model: 'scnet' })}>
            Detail
          </button>
        </div>
        {!data ? (
          <>
            <p>
              Separate vocals, drums, bass and other instruments on this device. Some sounds may bleed between stems.
            </p>
            <div className="fx-report">
              <strong>{fast ? 'Open-Unmix HQ' : 'SCNet'}</strong>
              <p>{fast ? 'Faster on phones and tablets.' : 'More separation detail. Uses more memory and time.'}</p>
              <p>First use · {fast ? '27' : '14'} MB download. Audio stays local.</p>
            </div>
            {job ? (
              <>
                <div className="stem-progress" role="status">
                  <span>{run ? job.stage : 'Separating another track'}</span>
                  <b>{Math.round(job.fraction * 100)}%</b>
                  <progress value={job.fraction} max="1" />
                </div>
                {run && (
                  <div className="fx-buttons">
                    <button onClick={job.cancel}>Cancel separation</button>
                  </div>
                )}
              </>
            ) : (
              <>
                {failure && (
                  <p role="alert" className="fx-caution">
                    {failure}
                  </p>
                )}
                <div className="fx-buttons">
                  <button className="fx-apply" onClick={() => void startSeparation(audio, model)}>
                    <Layers size={16} /> Separate stems
                  </button>
                </div>
              </>
            )}
          </>
        ) : (
          <>
            <div className="stem-title">
              <span className="fx-label">Mix · {fast ? 'Open-Unmix HQ' : 'SCNet'}</span>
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
                    setSelection(displayOrder.filter((j) => (j === i ? !selection.includes(j) : selection.includes(j))))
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
