import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { useAppStore } from '../store';
import type { Alignment, Offset } from '../lib/processors/alignment';
import { selectRecording, toggleAudioPlayback } from '../lib/useAudioPlayback';
import type { PcmAudio } from '../lib/dsp/pcm';

function send(worker: Worker, audio: PcmAudio, reference: boolean) {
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
  worker.postMessage({ reference, audio: { x, rate: audio.sampleRate } }, [x.buffer]);
}

export function TimeMatch({ close }: { close: () => void }) {
  const files = useAppStore((s) => s.recordings);
  const active = useAppStore((s) => s.activeRecording);
  const playing = useAppStore((s) => s.isPlaying);
  const saved = useAppStore((s) => s.alignment);
  const preview = useAppStore((s) => s.alignmentPreview);
  const [reference, choose] = useState(saved?.reference ?? active);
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
        if (data) offsets[id] = data;
        if (queue.length) {
          update(files.length - queue.length);
          try {
            send(worker, buffer(queue[0].id), false);
          } catch {
            fail();
          }
        } else {
          cancel();
          setResult({ reference, offsets });
          update(0);
        }
      };
      send(worker, buffer(reference), true);
      send(worker, buffer(queue[0].id), false);
    } catch {
      fail();
    }
  };
  const usable = result && Object.keys(result.offsets).length >= 2;
  return (
    <>
      <p>
        Choose a reference and compare shared sounds. Positive offsets mean the same moment occurs later in that take.
      </p>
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
                  disabled={!!done}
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
              <span>
                {file.id === reference
                  ? '0 ms'
                  : r
                    ? (r.seconds > 0 ? '+' : '') + (r.seconds * 1000).toFixed(1) + ' ms'
                    : result
                      ? 'No match'
                      : '—'}
              </span>
            </label>
          );
        })}
      </div>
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
                      : 'Offsets ready'
                  : 'No reliable match. Try takes of the same performance.'
                : 'Align starts, A/B loops and comparison meters.')}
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
          {done ? 'Cancel' : 'Find offsets'}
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
      <p>Playback only. Unmatched takes stay on their original clock. File lengths and exports stay unchanged.</p>
      <div className="match-actions">
        <button
          className="utility-button"
          onClick={() => {
            cancel();
            useAppStore.setState({ alignment: null });
            close();
          }}
        >
          {saved ? 'Turn off alignment' : 'Cancel'}
        </button>
        <button
          className="utility-button primary"
          disabled={!usable}
          onClick={() => {
            useAppStore.setState({ alignment: result, alignmentPreview: null });
            close();
          }}
        >
          Apply alignment
        </button>
      </div>
    </>
  );
}
