import { parameterReset } from '../parameterReset';
import { useEffect, type ReactNode } from 'react';
import { useAppStore } from '../../store';
import { selectionSpans } from '../../lib/dsp/playbackLoop';
import type { PcmAudio } from '../../lib/dsp/pcm';
import { flat, straight, type Pitch, type Stretch } from '../../lib/processors/warp';
import { deletePoint, editPoint, resetTimeline, setPoints, useTimeline } from './TimeLayer';
import { Choice, Slider } from './Controls';

type Props = { value: Pitch | Stretch; audio: PcmAudio; actions: ReactNode; busy: boolean; close: () => void };
export function TimeTools({ value: v, audio, actions, busy, close }: Props) {
  const selections = useAppStore((s) => s.selections);
  const { selected, drag, draw, selectRange } = useTimeline();
  useEffect(() => resetTimeline, []);
  const spans = selections.length ? selectionSpans(selections, audio.length) : [];
  const span = v.kind === 'stretch' && v.range >= 0 ? spans[v.range] : { start: 0, end: audio.length };
  const rate = audio.sampleRate;
  const set = useAppStore.getState().setEffect;
  const defaults = useAppStore.getInitialState().trackTools;
  const controls =
    v.kind === 'pitch' ? (
      <>
        <Slider
          name="Semitones"
          min={-24}
          max={24}
          neutral={defaults.pitch.semitones} value={v.semitones}
          change={(semitones) => set({ ...v, semitones })}
        />
        <Slider
          name="Cents"
          unit="ct"
          min={-100}
          max={100}
          neutral={defaults.pitch.cents} value={v.cents}
          change={(cents) => set({ ...v, cents })}
        />
        <label className="gate-check" {...parameterReset(() => set({ ...v, automate: defaults.pitch.automate }))}>
          <input type="checkbox" checked={v.automate} onChange={(e) => set({ ...v, automate: e.target.checked })} />
          Pitch automation
        </label>
      </>
    ) : (
      <>
        <div className="time-range">
          <span {...parameterReset(() => {
            if (v.range !== -1) { resetTimeline(); set({ ...v, range: -1, pins: straight() }); }
          })}>Range</span>
          <Choice<number> name="Range" value={span ? v.range : -2} neutral={-1}
            change={range => { resetTimeline(); set({ ...v, range, pins: straight() }); }}
            options={[[-1, 'Whole track'], ...spans.map(({ start, end }, i): [number, string] => [
              i, 'Selection ' + (i + 1) + ' · ' + (start / rate).toFixed(2) + '–' + (end / rate).toFixed(2) + ' s',
            ])]} />
        </div>
        {!spans.length && <p>Choose Select range to stretch just part of this track.</p>}
        <Slider
          name="Duration"
          unit="%"
          min={25}
          max={400}
          step={0.1}
          neutral={defaults.stretch.percent} value={v.percent}
          change={(percent) => set({ ...v, percent })}
        />
        {span && (
          <div className="gate-stats">
            <span>{((span.end - span.start) / rate).toFixed(2)} s</span>
            <span>→ {(((span.end - span.start) * v.percent) / 100 / rate).toFixed(2)} s</span>
          </div>
        )}
        <label className="gate-check" {...parameterReset(() => set({ ...v, preserve: defaults.stretch.preserve }))}>
          <input type="checkbox" checked={v.preserve} onChange={(e) => set({ ...v, preserve: e.target.checked })} />
          Preserve pitch
        </label>
        {v.preserve ? (
          <>
            <div className="fx-segment" {...parameterReset(() => set({ ...v, algorithm: defaults.stretch.algorithm }))}>
              {(['music', 'rhythm'] as const).map((algorithm) => (
                <button
                  key={algorithm}
                  aria-pressed={v.algorithm === algorithm}
                  onClick={() => set({ ...v, algorithm })}
                >
                  {algorithm === 'music' ? 'Music' : 'Rhythm'}
                </button>
              ))}
            </div>
            <p>
              {v.algorithm === 'music'
                ? 'Spectral processing for voices and sustained notes.'
                : 'Short waveform overlaps for drums and attacks.'}
            </p>
          </>
        ) : (
          <p>Varispeed links pitch to the speed of each interval.</p>
        )}
      </>
    );
  const pitch = v.kind === 'pitch';
  const points = drag?.points ?? (pitch ? v.line : v.pins);
  const i = drag?.index ?? Math.min(selected, points.length - 1);
  const point = points[i],
    interior = i > 0 && i < points.length - 1;
  const time = span ? (span.end - span.start) / rate : 0;
  const output = pitch ? time : (time * v.percent) / 100;
  const label = pitch ? 'point' : 'pin';
  const enabled = (!pitch || v.automate) && !!span;
  const update = (x: number, y: number) => setPoints(v, editPoint(v, i, x, y), i);
  return (
    <>
      <fieldset disabled={busy}>
        {controls}
        {(!pitch || v.automate) && (
          <>
            <div className="fx-segment" {...parameterReset(() => useTimeline.setState({ draw: false, selectRange: false }))}>
              {pitch ? (
                <>
                  <button aria-pressed={!draw} onClick={() => useTimeline.setState({ draw: false })}>
                    Points
                  </button>
                  <button aria-pressed={draw} onClick={() => useTimeline.setState({ draw: true })}>
                    Freehand
                  </button>
                </>
              ) : (
                <>
                  <button
                    aria-pressed={!selectRange}
                    disabled={!span}
                    onClick={() => useTimeline.setState({ selectRange: false })}
                  >
                    Move pins
                  </button>
                  <button
                    aria-pressed={selectRange}
                    onClick={() => {
                      useTimeline.setState({ selectRange: true });
                      close();
                    }}
                  >
                    Select range
                  </button>
                </>
              )}
            </div>
            <p>
              {pitch
                ? (draw
                    ? 'Draw across the waveform or spectrogram.'
                    : 'Tap to add points. Drag up or down to change pitch.') + ' The line adds to the base shift.'
                : selectRange
                  ? 'Drag across the editor to replace the time selection.'
                  : 'Tap to pin a sound. Drag the numbered line left or right. The dashed line marks the original time.'}
            </p>
            <button className="fx-view" onClick={close}>
              {pitch ? 'Draw on timeline' : selectRange ? 'Select on timeline' : 'Edit pins on timeline'}
            </button>
            {enabled && !selectRange && (
              <>
                <div className="time-point">
                  <button
                    aria-label={'Previous ' + label}
                    disabled={i === 0}
                    onClick={() => useTimeline.setState({ selected: i - 1 })}
                  >
                    ‹
                  </button>
                  <span>
                    {pitch ? 'Point ' + (i + 1) : interior ? 'Pin ' + i : i ? 'End' : 'Start'} ·{' '}
                    {(span.start / rate + point.x * time).toFixed(3)} s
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
                    name="Pitch offset" neutral={0}
                    unit="st"
                    min={-12}
                    max={12}
                    value={point.y}
                    step={0.01}
                    change={(y) => update(point.x, y)}
                  />
                ) : (
                  interior && (
                    <Slider
                      name="Destination" neutral={span.start / rate + point.x * output}
                      unit="s"
                      min={span.start / rate}
                      max={span.start / rate + output}
                      value={Number((span.start / rate + point.y * output).toFixed(3))}
                      step={0.001}
                      change={(y) => update(point.x, (y - span.start / rate) / output)}
                    />
                  )
                )}
                <div className="fx-buttons">
                  <button disabled={!interior} onClick={deletePoint}>
                    Delete {label}
                  </button>
                  <button onClick={() => setPoints(v, pitch ? flat() : straight(), 0)}>
                    Reset {pitch ? 'line' : 'pins'}
                  </button>
                </div>
              </>
            )}
          </>
        )}
      </fieldset>
      {actions}
    </>
  );
}
