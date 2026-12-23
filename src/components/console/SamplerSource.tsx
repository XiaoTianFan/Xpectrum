import { tapAfterDrag } from './Controls';
import { SourceOptions, ClipBrowser, sessionSample } from './SampleChoices';
import { SampleBuilder } from './SampleBuilder';
import { useEffect, useRef, useState } from 'react';
import { FolderOpen, Undo2, Redo2, X, Layers2 } from 'lucide-react';
import { clipLength, clamp, type Track } from '../../lib/console/model';
import { maxSampleSeconds } from '../../lib/console/sampler';
import { history, useConsole, session } from '../../lib/console/session';
import { decodeMediaFile } from '../../lib/importAudio';
import { captureSample, type SampleInput } from '../../lib/console/sampleImport';
import { loadSound } from '../../lib/console/sampleJobs';
import { type FactorySample } from '../../lib/console/sampleBank';
import { replaceSample } from './samplerEdit';
import { NumericEntry } from './Controls';
import { SamplePreset } from './SamplerDevice';

type Window = { input: SampleInput; duration: number; from: number; length: number };
export function SamplerSource({ track }: { track: Track }) {
  const docs = useConsole((s) => s.library);
  const [building, build] = useState<File[]>();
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
        input = sessionSample(which);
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
  if (building) return <SampleBuilder track={track} files={building} close={() => build(undefined)} />;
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
          multiple
          aria-label="Choose local sample"
          onChange={(e) => {
            const files = Array.from<File>(e.currentTarget.files ?? []);
            e.target.value = '';
            if (files.length > 1) {
              cancel();
              build(files);
            } else if (files.length) load(files[0]);
          }}
        />
        <div className="sample-files">
          <button
            onTouchStart={tapAfterDrag}
            className="utility-button"
            disabled={!!message}
            onClick={() => reader.current.click()}
          >
            <FolderOpen size={16} />
            Open file
          </button>
          <button
            onTouchStart={tapAfterDrag}
            className="utility-button"
            aria-label="Combine sounds"
            title="Combine files and clips into a kit or key zones"
            disabled={!!message}
            onClick={() => {
              cancel();
              build([]);
            }}
          >
            <Layers2 size={15} />
            <span>Combine</span>
          </button>
        </div>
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
