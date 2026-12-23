import { tapAfterDrag } from './Controls';
import { useShallow } from 'zustand/react/shallow';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { FolderOpen, Undo2, Redo2, X, ChevronLeft, ChevronRight } from 'lucide-react';
import { clipLength, clamp, type Track } from '../../lib/console/model';
import { maxSampleSeconds } from '../../lib/console/sampler';
import { history, useConsole, session } from '../../lib/console/session';
import { decodeMediaFile } from '../../lib/importAudio';
import { captureSample, type SampleInput } from '../../lib/console/sampleImport';
import { loadSound } from '../../lib/console/sampleJobs';
import { sampleNames, type FactorySample } from '../../lib/console/sampleBank';
import { replaceSample } from './samplerEdit';
import { NumericEntry } from './Controls';
import { SamplePreset } from './SamplerDevice';

const pageSize = 96;
function useClipRows(paged: boolean) {
  const clips = useConsole((s) => s.project.clips);
  const docs = useConsole((s) => s.library);
  const names = useConsole(useShallow((s) => new Map(s.project.tracks.map((t) => [t.id, t.name]))));
  return useMemo(() => {
    // Keep large projects out of the native select and the hot path
    // for patch edits. Build their index only on a browsing request.
    if (!paged && clips.length > pageSize) return;
    const rows: { id: string; label: string }[] = [];
    for (const c of clips) {
      const len = clipLength(c, docs);
      if (len <= 0) continue;
      const name = names.get(c.track),
        file = docs.get(c.source)?.name;
      const prefix = file && file !== name ? name + ' · ' + file : name;
      rows.push({ id: c.id, label: prefix + ' · ' + c.start.toFixed(2) + ' s · ' + len.toFixed(2) + ' s' });
    }
    return rows;
  }, [paged, clips, docs, names]);
}
const SourceOptions = memo(function SourceOptions() {
  const rows = useClipRows(false);
  const docs = useConsole((s) => s.library);
  return (
    <>
      {!rows ? (
        <option value="browse">Find a timeline clip…</option>
      ) : (
        !!rows.length && (
          <optgroup label="Timeline clips">
            {rows.map((c) => (
              <option key={c.id} value={'clip:' + c.id}>
                {c.label}
              </option>
            ))}
          </optgroup>
        )
      )}
      {!!docs.size && (
        <optgroup label="Open recordings">
          {Array.from(docs.values(), (d) => (
            <option key={d.id} value={'doc:' + d.id}>
              {d.name}
            </option>
          ))}
        </optgroup>
      )}
      <optgroup label="Factory samples">
        {Object.entries(sampleNames).map(([id, name]) => (
          <option key={id} value={'factory:' + id}>
            {name}
          </option>
        ))}
      </optgroup>
    </>
  );
});
function ClipBrowser({ choose, close }: { choose: (input: string) => void; close: () => void }) {
  const all = useClipRows(true);
  const [query, set] = useState('');
  const [offset, move] = useState(0);
  const filter = query.trim().toLowerCase();
  const results = useMemo(
    () => (filter ? all.filter((c) => c.label.toLowerCase().includes(filter)) : all),
    [all, filter],
  );
  const start = Math.min(offset, Math.max(0, Math.floor((results.length - 1) / pageSize)) * pageSize);
  const last = Math.min(results.length, start + pageSize);
  return (
    <div className="sample-window sample-search">
      <label>
        Find a clip
        <input
          type="search"
          placeholder="Track, file or time"
          value={query}
          onChange={(e) => {
            set(e.target.value);
            move(0);
          }}
        />
      </label>
      <label>
        Timeline clips
        <select value="" disabled={!results.length} onChange={(e) => choose(e.target.value)}>
          <option value="" disabled>
            {results.length ? 'Select a clip…' : 'No matching clips'}
          </option>
          {results.slice(start, last).map((c) => (
            <option key={c.id} value={'clip:' + c.id}>
              {c.label}
            </option>
          ))}
        </select>
      </label>
      <div className="sample-nav">
        <button
          onTouchStart={tapAfterDrag}
          aria-label="Previous clips"
          disabled={!start}
          onClick={() => move(start - pageSize)}
        >
          <ChevronLeft size={16} />
        </button>
        <output>{results.length ? start + 1 + '–' + last + ' / ' + results.length : '0'}</output>
        <button
          onTouchStart={tapAfterDrag}
          aria-label="Next clips"
          disabled={last >= results.length}
          onClick={() => move(last)}
        >
          <ChevronRight size={16} />
        </button>
        <button onTouchStart={tapAfterDrag} aria-label="Close clip search" onClick={close}>
          <X size={16} />
        </button>
      </div>
    </div>
  );
}

type Window = { input: SampleInput; duration: number; from: number; length: number };
export function SamplerSource({ track }: { track: Track }) {
  const docs = useConsole((s) => s.library);
  const [browsing, browse] = useState(false);
  const canUndo = useConsole((s) => s.before.length > 0);
  const canRedo = useConsole((s) => s.after.length > 0);
  const reader = useRef<HTMLInputElement>(null);
  const active = useRef<AbortController>(null);
  const [message, setMessage] = useState('');
  const [error, fail] = useState('');
  const [part, select] = useState<Window>();
  const sample = track.instrument.sample;
  function cancel() {
    active.current?.abort();
    active.current = null;
    setMessage('');
    select(undefined);
    browse(false);
    fail('');
  }
  useEffect(() => () => active.current?.abort(), []);
  async function load(which: string | File | Window) {
    cancel();
    if (which === 'browse') {
      browse(true);
      return;
    }
    const token = (active.current = new AbortController());
    const { signal } = token;
    const progress = (verb: string) => (fraction: number) => {
      if (!signal.aborted) setMessage(verb + ' · ' + Math.round(100 * fraction) + '%');
    };
    try {
      let input: SampleInput;
      if (typeof which === 'string') {
        if (!which) return;
        const [kind, id] = which.split(':');
        if (kind === 'factory') {
          setMessage('Preparing instrument…');
          const { sample, sampler } = await loadSound(id as FactorySample, signal);
          signal.throwIfAborted();
          replaceSample(track, sample, sampler);
          return;
        }
        const clip = kind === 'clip' ? session().project.clips.find((c) => c.id === id) : undefined;
        const doc = docs.get(clip?.source ?? +id);
        if (!doc) throw new Error('That source is no longer in the session.');
        input = {
          name: clip ? doc.name + ' · ' + clip.start.toFixed(2) + ' s' : doc.name,
          pcm: doc.buffer,
          clip,
          library: docs,
        };
      } else if (which instanceof File) {
        setMessage('Decoding ' + which.name);
        const { pcm } = await decodeMediaFile(which, { signal, update: progress('Decoding') });
        input = { pcm, name: which.name };
      } else input = which.input;
      signal.throwIfAborted();
      const duration = input.clip ? clipLength(input.clip, docs) : input.pcm.duration;
      const window = typeof which !== 'string' && !(which instanceof File) ? which : undefined;
      if (!window && duration > maxSampleSeconds) {
        select({ duration, input, from: 0, length: maxSampleSeconds });
        return;
      }
      setMessage('Preparing sample…');
      const source = await captureSample(
        input,
        window?.from ?? 0,
        window?.length ?? duration,
        signal,
        progress('Preparing'),
      );
      signal.throwIfAborted();
      replaceSample(track, source);
    } catch (e) {
      if (!signal.aborted) fail(e instanceof Error ? e.message : 'Could not open this sound.');
    } finally {
      if (!signal.aborted) {
        active.current = null;
        setMessage('');
      }
    }
  }
  return (
    <>
      <div className="sample-source">
        <label>
          <span>Sample source</span>
          <select value="" disabled={!!message} onChange={(e) => load(e.target.value)}>
            <option value="" disabled>
              {sample?.name ?? 'Choose a sound…'}
            </option>
            <SourceOptions />
          </select>
        </label>
        <input
          ref={reader}
          type="file"
          hidden
          aria-label="Choose local sample"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) load(f);
          }}
        />
        <button
          onTouchStart={tapAfterDrag}
          className="utility-button"
          disabled={!!message}
          onClick={() => reader.current.click()}
        >
          <FolderOpen size={16} />
          Open file
        </button>
        <label>
          <span>Preset</span>
          <SamplePreset track={track} />
        </label>
        <div className="sample-undo">
          <button
            onTouchStart={tapAfterDrag}
            aria-label="Undo"
            title="Undo"
            disabled={!!message || !canUndo}
            onClick={() => history(-1)}
          >
            <Undo2 size={16} />
          </button>
          <button
            onTouchStart={tapAfterDrag}
            aria-label="Redo"
            title="Redo"
            disabled={!!message || !canRedo}
            onClick={() => history(1)}
          >
            <Redo2 size={16} />
          </button>
        </div>
      </div>
      {browsing && <ClipBrowser choose={load} close={cancel} />}
      {message && (
        <div className="sample-window" role="status">
          {message}
          <button onTouchStart={tapAfterDrag} className="utility-button" onClick={cancel}>
            Cancel
          </button>
        </div>
      )}
      {error && (
        <div className="sample-window" role="alert">
          {error}
          <button onTouchStart={tapAfterDrag} aria-label="Dismiss" onClick={cancel}>
            <X size={16} />
          </button>
        </div>
      )}
      {part && (
        <div className="sample-window">
          <span>
            Choose up to {maxSampleSeconds} seconds of {part.input.name} ({part.duration.toFixed(2)} s)
          </span>
          <label>
            From (s)
            <NumericEntry
              label="Sample from"
              min={0}
              max={part.duration - 0.01}
              step={0.01}
              value={part.from}
              update={(from) => select({ ...part, from, length: Math.min(part.duration - from, part.length) })}
            />
          </label>
          <label>
            Length (s)
            <NumericEntry
              label="Sample length"
              min={0.01}
              max={Math.min(maxSampleSeconds, part.duration - part.from)}
              step={0.01}
              value={part.length}
              update={(n) => select({ ...part, length: clamp(n, 0.01, maxSampleSeconds) })}
            />
          </label>
          <button onTouchStart={tapAfterDrag} className="utility-button primary" onClick={() => load(part)}>
            Load range
          </button>
          <button onTouchStart={tapAfterDrag} className="utility-button" aria-label="Cancel range" onClick={cancel}>
            <X size={16} />
          </button>
        </div>
      )}
    </>
  );
}
