import { useMemo, useEffect, useRef, useState, type CSSProperties } from 'react';
import { useAppStore } from '../store';
import {
  correspondingTime,
  exactSearch,
  vocalSearch,
  type Search,
  type Alignment,
  type Offset,
} from '../lib/processors/alignment';
import { seekPlaybackToProgress, selectRecording, toggleAudioPlayback } from '../lib/useAudioPlayback';
import { matchTimeline } from '../lib/processors/matchTimeline';
import { MatchActions } from './MatchActions';
import { MatchWaveforms } from './MatchWaveforms';
import type { PcmAudio } from '../lib/dsp/pcm';

function send(worker: Worker, audio: PcmAudio, reference: boolean, options: Search) {
  // Use the more energetic channel. Summing polarity-inverted stereo
  // into a mono buffer would erase exactly the signal we need to match.
  let best = 0,
    ch = 0;
  audio.planes.forEach((pages, c) => {
    let energy = 0;
    for (const page of pages) for (let i = 0; i < page.length; i += 17) energy += page[i] ** 2;
    if (energy > best) {
      best = energy;
      ch = c;
    }
  });
  const x = audio.read(ch);
  worker.postMessage({ reference, options, audio: { x, rate: audio.sampleRate } }, [x.buffer]);
}

const ms = (s: number) => (s > 0 ? '+' : '') + (s * 1000).toFixed(1) + ' ms';

function description(match: Offset) {
  let min = 1,
    max = 1;
  const points = match.map;
  if (points)
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1],
        b = points[i];
      const ratio = (b.y - a.y) / (b.x - a.x);
      min = Math.min(min, ratio);
      max = Math.max(max, ratio);
    }
  const change = points ? Math.round(min * 100) + '–' + Math.round(max * 100) + '% duration' : 'Fixed';
  return change + (match.overlap ? ' · ' + match.overlap.toFixed(2) + ' s shared' : '');
}

function SearchFields({ options, set }: { options: Search; set: (values: Partial<Search>) => void }) {
  const [draft, setDraft] = useState<{ key: keyof Search; value: string }>(null);
  const field = (name: keyof Search, label: string, min: number, max: number, step = 1) => (
    <label>
      {label}
      <input
        type="number"
        min={min}
        max={max}
        step={step}
        value={draft?.key === name ? draft.value : options[name]}
        onFocus={(e) => e.currentTarget.select()}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
        }}
        onBlur={(e) => {
          const v = e.currentTarget.valueAsNumber;
          const n = Math.max(min, Math.min(max, v));
          if (Number.isFinite(n) && n !== options[name]) set({ [name]: n });
          setDraft(null);
        }}
        onChange={(e) => {
          setDraft({ key: name, value: e.currentTarget.value });
          const v = e.currentTarget.valueAsNumber;
          if (Number.isFinite(v) && v >= min && v <= max) set({ [name]: v });
        }}
      />
    </label>
  );
  return (
    <>
      <div className="match-views" role="group" aria-label="Alignment method">
        <button aria-pressed={!options.stretch} onClick={() => set({ stretch: 0 })}>
          Fixed offset
        </button>
        <button
          aria-pressed={!!options.stretch}
          onClick={() =>
            set({
              stretch: vocalSearch.stretch,
              spacing: vocalSearch.spacing,
              fit: options.fit === exactSearch.fit ? vocalSearch.fit : options.fit,
            })
          }
        >
          Vocal takes
        </button>
      </div>
      <div className="time-stretch">
        <label htmlFor="timing-limit">Max stretch</label>
        <input
          id="timing-limit"
          type="range"
          min="0"
          max="40"
          step="1"
          value={options.stretch}
          aria-valuetext={options.stretch ? 'Plus or minus ' + options.stretch + ' percent' : 'Off'}
          onChange={(e) => set({ stretch: e.currentTarget.valueAsNumber })}
        />
        <output>{options.stretch ? '±' + options.stretch + '%' : 'Off'}</output>
      </div>
      <p>
        {options.stretch
          ? 'Follow changes in phrasing while preserving pitch. Each interval can last ' +
            (100 - options.stretch) +
            '–' +
            (100 + options.stretch) +
            '% of its original duration.'
          : 'Shift the start only. Use Vocal takes for different performances of a phrase.'}
      </p>
      <details>
        <summary>Search settings</summary>
        <div className="time-search">
          {field('center', 'Expected offset (s)', -86400, 86400, 0.01)}
          {field('radius', 'Search ± (s)', 0, 86400, 0.01)}
          {field('overlap', 'Min overlap (%)', 10, 100)}
          {field('fit', 'Min fit (%)', 20, 100)}
          {options.stretch > 0 && (
            <label>
              Anchor spacing
              <select value={options.spacing} onChange={(e) => set({ spacing: Number(e.currentTarget.value) })}>
                {[80, 140, 240, 500, 1000].map((n) => (
                  <option key={n} value={n}>
                    {n} ms
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
        <p>
          Zero search radius scans the full recording. Overlap is relative to the shorter take. Lower fit admits weaker
          matches.{options.stretch ? ' Closer anchors follow syllables more tightly.' : ''}
        </p>
      </details>
    </>
  );
}

export function TimeMatch({ close }: { close: () => void }) {
  const files = useAppStore((s) => s.recordings);
  const active = useAppStore((s) => s.activeRecording);
  const playing = useAppStore((s) => s.isPlaying);
  const busy = useAppStore((s) => s.isProcessing);
  const saved = useAppStore((s) => s.alignment);
  const preview = useAppStore((s) => s.alignmentPreview);
  const [reference, choose] = useState(saved?.reference ?? active);
  const [options, setOptions] = useState<Search>(saved?.options ?? exactSearch);
  const [result, setResult] = useState<Alignment>(saved);
  const [done, update] = useState(0);
  const [error, setError] = useState('');
  const job = useRef<Worker>(null);
  const cancel = () => {
    job.current?.terminate();
    job.current = null;
    useAppStore.setState({ alignmentPreview: null });
  };
  useEffect(() => cancel, []);
  const run = () => {
    cancel();
    update(1);
    setResult(null);
    setError('');
    const offsets: Record<number, Offset> = { [reference]: { seconds: 0, score: 1 } };
    const choices: Record<number, Offset[]> = {};
    const queue = files.filter((f) => f.id !== reference);
    const buffer = (id: number) => {
      const doc = files.find((f) => f.id === id).parked ?? useAppStore.getState();
      return doc.audioHistory[doc.currentHistoryIndex].audioBuffer;
    };
    function fail() {
      cancel();
      update(0);
      setError('Could not compare these files. Try shorter recordings.');
    }
    try {
      const worker = (job.current = new Worker(new URL('../lib/processors/align.worker.ts', import.meta.url), {
        type: 'module',
      }));
      worker.onerror = worker.onmessageerror = fail;
      worker.onmessage = ({ data }) => {
        if (job.current !== worker) return;
        const { id } = queue.shift();
        if (data?.length) {
          offsets[id] = data[0];
          choices[id] = data;
        }
        if (queue.length) {
          update(files.length - queue.length);
          try {
            send(worker, buffer(queue[0].id), false, options);
          } catch {
            fail();
          }
        } else {
          cancel();
          setResult({ reference, offsets, options, choices });
          update(0);
        }
      };
      send(worker, buffer(reference), true, options);
      send(worker, buffer(queue[0].id), false, options);
    } catch {
      fail();
    }
  };
  const usable = result && Object.keys(result.offsets).length >= 2;
  const timeline = useMemo(() => {
    if (!usable) return null;
    const state = useAppStore.getState();
    return matchTimeline(
      files.map((f) => {
        const doc = f.parked ?? state;
        return { id: f.id, audio: doc.audioHistory[doc.currentHistoryIndex].audioBuffer };
      }),
      result,
    );
  }, [files, result, usable]);
  function jumpToMatch(id: number) {
    const state = useAppStore.getState();
    const start = Math.max(0, -result.offsets[id].seconds);
    const time = correspondingTime(result, reference, active, start);
    void seekPlaybackToProgress((100 * time) / state.audioHistory[state.currentHistoryIndex].duration);
  }
  return (
    <>
      <fieldset className="time-content" disabled={busy}>
        <fieldset className="time-fields" disabled={busy || !!done}>
          <SearchFields
            options={options}
            set={(patch) => {
              cancel();
              setOptions({ ...options, ...patch });
              setResult(null);
              setError('');
            }}
          />
        </fieldset>
        <div className="match-columns">
          <span>Reference</span>
          <span>Fit</span>
          <span>Offset</span>
        </div>
        <div className="match-list" role="radiogroup" aria-label="Time reference">
          {files.map((file) => {
            const r = result?.offsets[file.id];
            return (
              <label
                key={file.id}
                style={{ '--track': file.color } as CSSProperties}
                data-selected={file.id === reference}
              >
                <span className="match-file">
                  <input
                    type="radio"
                    name="time-reference"
                    checked={file.id === reference}
                    disabled={busy || !!done}
                    aria-label={'Time reference ' + file.label}
                    onChange={() => {
                      cancel();
                      choose(file.id);
                      setResult(null);
                      setError('');
                    }}
                  />
                  <b>{file.label}</b>
                  <span title={file.name}>{file.name}</span>
                </span>
                <span>{file.id === reference ? 'Ref' : r ? Math.round(r.score * 100) + '%' : '—'}</span>
                <span>{file.id === reference ? '0 ms' : r ? ms(r.seconds) : result ? 'No match' : '—'}</span>
              </label>
            );
          })}
        </div>
        {timeline && <MatchWaveforms timeline={timeline} />}
        {usable &&
          files.map((file) => {
            const choices = result.choices?.[file.id];
            const selected = result.offsets[file.id];
            if (!choices || !selected) return null;
            return (
              <div className="time-result" key={file.id}>
                <b style={{ color: file.color }}>{file.label}</b>
                {choices.length > 1 && (
                  <select
                    aria-label={'Match for ' + file.label}
                    value={choices.indexOf(selected)}
                    onChange={(e) => {
                      const next = {
                        ...result,
                        offsets: { ...result.offsets, [file.id]: choices[+e.currentTarget.value] },
                      };
                      setResult(next);
                      if (preview) useAppStore.setState({ alignmentPreview: next });
                    }}
                  >
                    {choices.map((c, i) => (
                      <option key={i} value={i}>
                        {ms(c.seconds)} · {Math.round(c.score * 100)}%
                      </option>
                    ))}
                  </select>
                )}
                <span>{description(selected)}</span>
                {preview && (active === file.id || active === reference) && (
                  <button type="button" aria-label={'Go to match ' + file.label} onClick={() => jumpToMatch(file.id)}>
                    Go to match
                  </button>
                )}
              </div>
            );
          })}
        <div className="match-status" role="status">
          <span>
            {error ||
              (done
                ? 'Comparing ' + done + ' / ' + (files.length - 1) + '…'
                : result
                  ? usable
                    ? preview
                      ? 'Preview on · Switch takes to listen'
                      : result === saved
                        ? 'Time alignment on'
                        : 'Matches ready'
                    : 'No reliable match. Try a wider range or lower minimum fit.'
                  : 'Positive offset means the take starts its phrase later.')}
          </span>
          <button
            className="utility-button"
            onClick={
              done
                ? () => {
                    cancel();
                    update(0);
                  }
                : run
            }
          >
            {done ? 'Cancel' : options.stretch ? 'Find matches' : 'Find offsets'}
          </button>
        </div>
        {usable && (
          <div className="match-listen">
            <button
              aria-pressed={!!preview}
              onClick={() => useAppStore.setState({ alignmentPreview: preview ? null : result })}
            >
              Preview
            </button>
            <button onClick={toggleAudioPlayback}>{playing ? 'Pause' : 'Play'}</button>
            {files.map((f) => (
              <button
                key={f.id}
                aria-label={'Audition ' + f.label}
                aria-pressed={f.id === active}
                disabled={!result.offsets[f.id]}
                onClick={() => selectRecording(f.id)}
              >
                {f.label}
              </button>
            ))}
          </div>
        )}
      </fieldset>
      <MatchActions
        mode="alignment"
        label={files.find((f) => f.id === reference)?.label}
        plan={timeline && { time: timeline }}
        apply={() => useAppStore.setState({ alignment: result, alignmentPreview: null })}
        turnOff={
          saved && !done
            ? () => {
                cancel();
                useAppStore.setState({ alignment: null });
              }
            : undefined
        }
        close={close}
      />
    </>
  );
}
