import { tapAfterDrag } from './Controls';
import { useEffect, useRef, useState } from 'react';
import { FolderOpen, Undo2, Redo2, X } from 'lucide-react';
import { clipLength, clamp, type Track } from '../../lib/console/model';
import { maxSampleSeconds } from '../../lib/console/sampler';
import { history, useConsole } from '../../lib/console/session';
import { decodeMediaFile } from '../../lib/importAudio';
import { captureSample, type SampleInput } from '../../lib/console/sampleImport';
import { factorySample, sampleNames, type FactorySample } from '../../lib/console/sampleBank';
import { replaceSample } from './samplerEdit';
import { NumericEntry } from './Controls';
import { SamplePreset } from './SamplerDevice';

type Window = { input: SampleInput; duration: number; from: number; length: number };
export function SamplerSource({ track }: { track: Track }) {
  const docs = useConsole((s) => s.library);
  const project = useConsole((s) => s.project);
  const clips = project.clips.filter((c) => clipLength(c, docs) > 0);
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
    fail('');
  }
  useEffect(() => () => active.current?.abort(), []);
  async function load(which: string | File | Window) {
    cancel();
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
          const { sample, sampler } = factorySample(id as FactorySample);
          replaceSample(track, sample, sampler);
          return;
        }
        const clip = kind === 'clip' ? clips.find((c) => c.id === id) : undefined;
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
            {!!clips.length && (
              <optgroup label="Timeline clips">
                {clips.map((c) => (
                  <option key={c.id} value={'clip:' + c.id}>
                    {project.tracks.find((t) => t.id === c.track)?.name} · {c.start.toFixed(2)} s ·{' '}
                    {clipLength(c, docs).toFixed(2)} s
                  </option>
                ))}
              </optgroup>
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
