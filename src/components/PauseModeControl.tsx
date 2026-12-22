import { useRef } from 'react';
import { Check, X } from 'lucide-react';
import { setPauseMode, usePauseMode, type PauseMode } from '../lib/pauseMode';
import './pauseModeControl.css';

const choices = {
  stay: 'Stay at paused position',
  return: 'Return to play start',
};

function PlayheadIcon({ mode }: { mode: PauseMode }) {
  return (
    <svg
      width="23"
      height="23"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M2.5 4h6l-3 4z" fill="currentColor" />
      <path d="M5.5 8v12" />
      {mode === 'stay' ? <path d="M13 8v10m6-10v10" /> : <path d="m13 9-3.5 3.5L13 16m-3.5-3.5H20V7" />}
    </svg>
  );
}

export function PauseModeControl() {
  const mode = usePauseMode();
  const dialog = useRef<HTMLDialogElement>(null);
  return (
    <>
      <button
        className="pause-position"
        aria-label="Playhead on pause"
        aria-haspopup="dialog"
        title={'Playhead on pause · ' + choices[mode]}
        aria-description={choices[mode]}
        data-mode={mode}
        onClick={() => dialog.current.showModal()}
      >
        <PlayheadIcon mode={mode} />
      </button>
      <dialog
        className="speed-dialog pause-position-dialog"
        ref={dialog}
        aria-label="Playhead on pause"
        onClick={(e) => {
          if (e.target === dialog.current) dialog.current.close();
        }}
      >
        <div>
          <div className="flex items-center justify-between">
            <h2 className="font-bold">Playhead on pause</h2>
            <button
              className="grid size-11 place-items-center"
              aria-label="Close playhead options"
              onClick={() => dialog.current.close()}
            >
              <X size={18} />
            </button>
          </div>
          {(['stay', 'return'] as const).map((choice) => (
            <button
              key={choice}
              className="pause-choice"
              aria-pressed={mode === choice}
              onClick={() => {
                setPauseMode(choice);
                dialog.current.close();
              }}
            >
              <PlayheadIcon mode={choice} />
              {choices[choice]}
              {mode === choice && <Check size={18} aria-hidden="true" />}
            </button>
          ))}
          <p className="text-xs text-stone-600 mt-3">
            Applies in Editor and Console when you pause or reach the end of playback.
          </p>
        </div>
      </dialog>
    </>
  );
}
