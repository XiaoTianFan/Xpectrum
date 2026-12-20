import { parameterReset } from '../parameterReset';
import { useEffect, type ReactNode } from 'react';
import { useAppStore } from '../../store';
import type { PcmAudio } from '../../lib/dsp/pcm';
import { flat, straight, stretchFrames, timeline, type Pitch, type Stretch } from '../../lib/processors/warp';
import {
  deletePoint,
  editPoint,
  localPercent,
  resetTimeline,
  setStretchMode,
  setPoints,
  useTimeline,
} from './TimeLayer';
import { Slider } from './Controls';

type Props = { value: Pitch | Stretch; audio: PcmAudio; actions: ReactNode; busy: boolean };
export function TimeTools({ value: v, audio, actions, busy }: Props) {
  const { selected, drag, draw } = useTimeline();
  useEffect(() => resetTimeline, []);
  const pitch = v.kind === 'pitch';
  const envelope = pitch || v.mode === 'curve';
  const points = drag?.effect === v ? drag.points : timeline(v);
  const i = drag?.effect === v ? drag.index : Math.min(selected, points.length - 1);
  const point = points[i],
    interior = i > 0 && i < points.length - 1;
  const output = pitch ? audio.duration : stretchFrames({ ...v, curve: points }, audio.length) / audio.sampleRate;
  const label = envelope ? 'point' : 'pin';
  const update = (y: number) => setPoints(v, editPoint(v, i, point.x, y), i);
  const set = useAppStore.getState().setEffect;
  const defaults = useAppStore.getInitialState().trackTools;
  const controls =
    v.kind === 'pitch' ? (
      <>
        <Slider
          name="Semitones"
          min={-24}
          max={24}
          neutral={defaults.pitch.semitones}
          value={v.semitones}
          change={(semitones) => set({ ...v, semitones })}
        />
        <Slider
          name="Cents"
          unit="ct"
          min={-100}
          max={100}
          neutral={defaults.pitch.cents}
          value={v.cents}
          change={(cents) => set({ ...v, cents })}
        />
        <label className="gate-check" {...parameterReset(() => set({ ...v, automate: defaults.pitch.automate }))}>
          <input type="checkbox" checked={v.automate} onChange={(e) => set({ ...v, automate: e.target.checked })} />
          Pitch automation
        </label>
      </>
    ) : (
      <>
        <Slider
          name="Whole track duration"
          unit="%"
          min={25}
          max={400}
          step={0.1}
          neutral={defaults.stretch.percent}
          value={v.percent}
          change={(percent) => set({ ...v, percent })}
        />
        <div className="gate-stats" aria-label="Track duration before and after stretch">
          <span>{audio.duration.toFixed(2)} s</span>
          <span>→ {output.toFixed(2)} s</span>
        </div>
        <div
          className="fx-segment"
          role="group"
          aria-label="Algorithm"
          {...parameterReset(() => set({ ...v, preserve: true, algorithm: defaults.stretch.algorithm }))}
        >
          {(['music', 'rhythm', 'varispeed'] as const).map((algorithm) => (
            <button
              key={algorithm}
              aria-pressed={algorithm === (v.preserve ? v.algorithm : 'varispeed')}
              onClick={() =>
                set(algorithm === 'varispeed' ? { ...v, preserve: false } : { ...v, preserve: true, algorithm })
              }
            >
              {algorithm === 'music' ? 'Music' : algorithm === 'rhythm' ? 'Rhythm' : 'Varispeed'}
            </button>
          ))}
        </div>
        <p>
          {!v.preserve
            ? 'Pitch follows playback speed.'
            : v.algorithm === 'music'
              ? 'Preserves pitch for voices and sustained notes.'
              : 'Preserves pitch with short overlaps for percussion.'}
        </p>
        <div
          className="fx-segment"
          role="group"
          aria-label="Stretch mode"
          {...parameterReset(() => setStretchMode(v, defaults.stretch.mode))}
        >
          <button aria-pressed={!envelope} onClick={() => setStretchMode(v, 'interval')}>
            Interval
          </button>
          <button aria-pressed={envelope} onClick={() => setStretchMode(v, 'curve')}>
            Curve
          </button>
        </div>
      </>
    );
  return (
    <>
      <fieldset disabled={busy}>
        {controls}
        {(!pitch || v.automate) && (
          <>
            {envelope && (
              <div
                className="fx-segment"
                role="group"
                aria-label="Drawing mode"
                {...parameterReset(() => useTimeline.setState({ draw: false }))}
              >
                <button aria-pressed={!draw} onClick={() => useTimeline.setState({ draw: false })}>
                  Points
                </button>
                <button aria-pressed={draw} onClick={() => useTimeline.setState({ draw: true })}>
                  Freehand
                </button>
              </div>
            )}
            <p>
              {pitch
                ? (draw
                    ? 'Draw across the waveform or spectrogram.'
                    : 'Tap to add points. Drag up or down to change pitch.') + ' The line adds to the base shift.'
                : envelope
                  ? (draw ? 'Draw on the graph.' : 'Tap to add points and drag to shape the curve.') +
                    ' Above 100% stretches time. Below 100% shortens it.'
                  : 'Tap to pin a sound. Drag the numbered line left or right. The dashed line marks the original time.'}
            </p>
            <div className="time-point">
              <button
                aria-label={'Previous ' + label}
                disabled={i === 0}
                onClick={() => useTimeline.setState({ selected: i - 1 })}
              >
                ‹
              </button>
              <span>
                {envelope ? 'Point ' + (i + 1) : interior ? 'Pin ' + i : i ? 'End' : 'Start'} ·{' '}
                {(point.x * (envelope ? output : audio.duration)).toFixed(3)} s
              </span>
              <button
                aria-label={'Next ' + label}
                disabled={i === points.length - 1}
                onClick={() => useTimeline.setState({ selected: i + 1 })}
              >
                ›
              </button>
            </div>
            {pitch ? (
              <Slider
                name="Pitch offset"
                neutral={0}
                unit="st"
                min={-12}
                max={12}
                value={point.y}
                step={0.01}
                change={update}
              />
            ) : envelope ? (
              <Slider
                name="Local stretch"
                neutral={100}
                unit="%"
                min={50}
                max={200}
                value={localPercent(point.y)}
                step={0.1}
                change={(n) => update(Math.log2(n / 100))}
              />
            ) : (
              interior && (
                <Slider
                  name="Destination"
                  neutral={point.x * output}
                  unit="s"
                  min={0}
                  max={output}
                  value={Number((point.y * output).toFixed(3))}
                  step={0.001}
                  change={(y) => update(y / output)}
                />
              )
            )}
            <div className="fx-buttons">
              <button disabled={!interior} onClick={deletePoint}>
                Delete {label}
              </button>
              <button onClick={() => setPoints(v, envelope ? flat() : straight(), 0)}>
                Reset {pitch ? 'line' : envelope ? 'curve' : 'pins'}
              </button>
            </div>
          </>
        )}
      </fieldset>
      {actions}
    </>
  );
}
