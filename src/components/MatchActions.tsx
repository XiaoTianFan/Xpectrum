import { useEffect, useRef, useState } from 'react';
import { renderMatch, type RenderMatch } from '../lib/processors/renderMatch';
import { useAppStore } from '../store';

type Props = {
  label?: string;
  mode?: 'alignment' | 'matching';
  plan?: RenderMatch;
  apply: () => void;
  turnOff?: () => void;
  close: () => void;
};

export function MatchActions({ label, mode = 'matching', plan, apply, turnOff, close }: Props) {
  const task = useRef<AbortController>(null);
  const [progress, setProgress] = useState<number>(null);
  const [error, setError] = useState('');
  const busy = useAppStore((s) => s.isProcessing);
  const time = plan && 'time' in plan;
  const muted = plan && 'level' in plan && plan.level.muted;
  useEffect(() => () => task.current?.abort(), []);
  async function render() {
    if (!plan || busy || task.current) return;
    const job = (task.current = new AbortController());
    setError('');
    setProgress(0);
    try {
      await renderMatch(plan, job.signal, (n) => setProgress(Math.floor(n * 100)));
      if (!job.signal.aborted) close();
    } catch (e) {
      if (!job.signal.aborted) setError(e instanceof Error ? e.message : 'Could not render. Try shorter recordings.');
    } finally {
      setProgress(null);
      task.current = null;
    }
  }
  const to = label ? ' to ' + label : '';
  return (
    <>
      {turnOff && (
        <button
          className="match-off"
          disabled={busy}
          onClick={() => {
            turnOff();
            close();
          }}
        >
          Turn off {mode}
        </button>
      )}
      {plan && (
        <p>
          {time
            ? 'Render pads matched takes with silence to ' +
              plan.time.duration.toFixed(3) +
              ' s. Unmatched takes stay unchanged.'
            : muted
              ? 'Unmute to render the matched gains.'
              : 'Render writes the matched gains into the audio and resets those faders to 0 dB.'}{' '}
          Undo is available per take.
        </p>
      )}
      <div className="match-actions">
        {error && <p role="alert">{error}</p>}
        <button
          className="utility-button primary"
          disabled={!plan || busy}
          onClick={() => {
            apply();
            close();
          }}
        >
          Match playback{to}
        </button>
        <button className="utility-button" disabled={!plan || busy || muted} onClick={render}>
          {progress === null ? 'Render match' + to : 'Rendering ' + progress + '%'}
        </button>
      </div>
    </>
  );
}
