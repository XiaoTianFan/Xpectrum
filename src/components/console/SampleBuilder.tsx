import { useEffect, useRef, useState } from 'react';
import { ChevronUp, ChevronDown, X, FolderPlus, Layers2 } from 'lucide-react';
import { decodeMediaFile } from '../../lib/importAudio';
import { session } from '../../lib/console/session';
import { clipLength, type Track } from '../../lib/console/model';
import { samplerPreset, sliceEnd, sliceLimit, maxSampleSeconds } from '../../lib/console/sampler';
import { rootModes, namedKey, type BuildRequest, type Piece } from '../../lib/console/sampleAssembly';
import { capturePlanes, type SampleInput } from '../../lib/console/sampleImport';
import { sampleJob } from '../../lib/console/sampleJobs';
import { noteName } from '../../lib/console/instrument';
import { tapAfterDrag } from './Controls';
import { SourceOptions, ClipBrowser, sessionSample } from './SampleChoices';
import { replaceSample } from './samplerEdit';

type Item = { name: string; input: File | string; count: number };
const local = (file: File): Item => ({ name: file.name, input: file, count: 1 });
type Props = { track: Track; files: File[]; close: () => void };
export function SampleBuilder({ track, files, close }: Props) {
  const { sampler: p, sample: s } = track.instrument;
  const [rows, set] = useState(() => files.map(local));
  const [mode, map] = useState<BuildRequest['mode']>(p.mode === 'zones' ? 'zones' : 'slices');
  const [roots, tune] = useState<BuildRequest['roots']>('listen');
  const [title, name] = useState('');
  const [browsing, browse] = useState(false);
  const [error, fail] = useState('');
  const [busy, show] = useState('');
  const active = useRef<AbortController>(null);
  const input = useRef<HTMLInputElement>(null);
  const count = rows.reduce((n, item) => n + item.count, 0);
  const valid = count >= 2 && count <= sliceLimit;
  const zones = mode === 'zones';
  const many = rows.length > 0;
  const current = p.mode === 'keys' ? 1 : p.slices.length;
  useEffect(() => () => active.current?.abort(), []);
  function change(list: Item[]) {
    set(list);
    fail('');
    browse(false);
  }
  function add(which: string) {
    if (which === 'browse') {
      browse(true);
      return;
    }
    const self = which === 'here';
    change([...rows, { input: which, name: self ? s.name : sessionSample(which).name, count: self ? current : 1 }]);
  }
  function move(i: number, j: number) {
    const list = rows.slice();
    list.splice(j, 0, ...list.splice(i, 1));
    change(list);
  }
  async function build() {
    if (!valid || active.current) return;
    const token = (active.current = new AbortController());
    const signal = token.signal;
    const pieces: Piece[] = [];
    let duration = 0;
    const check = (seconds: number) => {
      duration += seconds;
      if (duration > maxSampleSeconds + 1e-8)
        throw new Error('Choose up to ' + maxSampleSeconds + ' seconds in total. Trim a clip or remove a row.');
    };
    fail('');
    browse(false);
    try {
      for (const { name, input } of rows) {
        signal.throwIfAborted();
        if (input === 'here') {
          check((p.end - p.start) / s.rate);
          for (let i = 0; i < current; i++) {
            const cut = p.mode === 'keys' ? undefined : p.slices[i];
            const [start, end] = cut ? [cut.frame, sliceEnd(p, i)] : [p.start, p.end];
            // These private copies can transfer to the worker. Never
            // detach a sample that a live voice or undo history owns.
            pieces.push({ name, rate: s.rate, cut, planes: s.planes.map((c) => c.slice(start, end)) });
          }
          continue;
        }
        const stage = 'Reading ' + (pieces.length + 1) + '/' + count + ' · ' + name;
        const progress = (fraction: number) => {
          if (!signal.aborted) show(stage + ' · ' + Math.round(fraction * 100) + '%');
        };
        show(stage);
        const data: SampleInput =
          typeof input === 'string'
            ? sessionSample(input)
            : { name, pcm: (await decodeMediaFile(input, { signal, update: progress })).pcm };
        const length = data.clip ? clipLength(data.clip, data.library) : data.pcm.duration;
        check(length);
        pieces.push(await capturePlanes(data, 0, length, signal, progress));
      }
      show(zones && roots === 'listen' ? 'Preparing audio and learning roots…' : 'Assembling samples…');
      const { sample, slices } = await sampleJob(
        { kind: 'assemble', name: title || (zones ? 'Key zones' : 'Sample kit') + ' · ' + count, mode, roots, pieces },
        signal,
      );
      signal.throwIfAborted();
      const latest = session().project.tracks.find((t) => t.id === track.id)?.instrument;
      if (latest?.sample !== s || latest?.sampler !== p)
        throw new Error('The instrument changed. Check the current sample and try again.');
      replaceSample(track, sample, { ...samplerPreset(zones ? 'mapped' : 'pads', sample), slices });
      close();
    } catch (e) {
      if (!signal.aborted) fail(e instanceof Error ? e.message : 'Could not assemble these sounds.');
    } finally {
      active.current = null;
      if (!signal.aborted) show('');
    }
  }
  return (
    <section className="sample-builder" aria-label="Combine sounds">
      <div className="builder-head">
        <Layers2 size={16} />
        <strong>Combine sounds</strong>
        <span>
          {count}/{sliceLimit} · {maxSampleSeconds} s max
        </span>
        <button className="utility-button" onTouchStart={tapAfterDrag} onClick={close}>
          Cancel
        </button>
      </div>
      <fieldset disabled={!!busy}>
        <div className="builder-row">
          <label>
            Add from session
            <select value="" onChange={(e) => add(e.target.value)}>
              <option value="" disabled>
                Choose a source…
              </option>
              {s && (
                <option value="here">
                  Current {current > 1 ? current + ' cuts' : 'trim'} · {s.name}
                </option>
              )}
              <SourceOptions bank />
            </select>
          </label>
          <input
            hidden
            ref={input}
            type="file"
            multiple
            aria-label="Add sample files"
            onChange={(e) => {
              const files = Array.from<File>(e.currentTarget.files ?? []);
              e.target.value = '';
              if (files.length) change([...rows, ...files.map(local)]);
            }}
          />
          <button className="utility-button" onTouchStart={tapAfterDrag} onClick={() => input.current.click()}>
            <FolderPlus size={15} />
            Add files
          </button>
        </div>
        {browsing && <ClipBrowser choose={add} close={() => browse(false)} />}
        {many && (
          <ol aria-label="Sample order">
            {rows.map(({ name, count }, i) => {
              const root = namedKey(name);
              return (
                <li key={i}>
                  <span title={name}>
                    {i + 1}. {name}
                  </span>
                  {count > 1 ? (
                    <b>×{count}</b>
                  ) : zones && roots === 'label' && root !== undefined ? (
                    <b>{noteName(root)}</b>
                  ) : null}
                  <button
                    disabled={!i}
                    aria-label={'Move sound ' + (i + 1) + ' up'}
                    onTouchStart={tapAfterDrag}
                    onClick={() => move(i, i - 1)}
                  >
                    <ChevronUp size={15} />
                  </button>
                  <button
                    disabled={i === rows.length - 1}
                    aria-label={'Move sound ' + (i + 1) + ' down'}
                    onTouchStart={tapAfterDrag}
                    onClick={() => move(i, i + 1)}
                  >
                    <ChevronDown size={15} />
                  </button>
                  <button
                    aria-label={'Remove sound ' + (i + 1)}
                    onTouchStart={tapAfterDrag}
                    onClick={() => change(rows.filter((_, j) => i !== j))}
                  >
                    <X size={15} />
                  </button>
                </li>
              );
            })}
          </ol>
        )}
        <div className="builder-settings">
          <label>
            Bank name
            <input
              maxLength={140}
              placeholder={zones ? 'Key zones' : 'Sample kit'}
              value={title}
              onChange={(e) => name(e.target.value)}
            />
          </label>
          <label>
            Map to
            <select value={mode} onChange={(e) => map(e.target.value as typeof mode)}>
              <option value="slices">Slice pads</option>
              <option value="zones">Key zones</option>
            </select>
          </label>
          {zones && (
            <label>
              Root assignment
              <select value={roots} onChange={(e) => tune(e.target.value as typeof roots)}>
                {Object.entries(rootModes).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
          )}
          <button className="utility-button primary" onTouchStart={tapAfterDrag} disabled={!valid} onClick={build}>
            Build instrument
          </button>
        </div>
      </fieldset>
      {busy ? (
        <span role="status">{busy}</span>
      ) : error || count > sliceLimit ? (
        <span role="alert">{error || 'Remove sounds to stay within ' + sliceLimit + ' slices.'}</span>
      ) : (
        <span>
          {!many ? 'Choose two or more sounds. ' : ''}
          {zones
            ? 'Layer soft takes first. Unidentified notes start at C4. Adjust roots in Key map.'
            : 'Each sound plays on its own pad, starting at C2.'}
        </span>
      )}
    </section>
  );
}
