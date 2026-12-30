import { useEffect, useRef, useState, type DragEvent as ReactDragEvent } from 'react';
import {
  AudioLines,
  Check,
  FileText,
  FolderOpen,
  Image as ImageIcon,
  Plus,
  RotateCcw,
  Type,
  Video,
} from 'lucide-react';
import { useAppStore } from '../../store';
import { onConsole, useStudio } from '../../lib/console/actions';
import { medium } from '../../lib/sonify/classify';
import {
  clamp,
  defaults,
  limits,
  upperLimit,
  type Medium,
  type Settings,
  type Render,
} from '../../lib/sonify/model';
import { editorTarget, SoundRenderer, revision, trackName } from '../../lib/sonify/client';
import { Dialog } from '../console/Controls';
import { demo, useSource, type Source } from './useSource';
import { NumberBox, Parameters } from './Parameters';
import { Preview, Surface, Picture } from './Preview';
import { useAudition } from './audition';
import './mediaToSound.css';

const tabs = [
  ['image', 'Image', ImageIcon],
  ['video', 'Video', Video],
  ['text', 'Text', Type],
] as const;
type Draft = { source: Source; settings: Settings };
const memory = new WeakMap<object, Draft>();
const make = (kind: Medium, file?: File): Draft => ({ source: { kind, file }, settings: defaults(kind) });
const errorMessage = (e: unknown) => (e as Error)?.message || 'Could not prepare the sound.';
type Props = { close: () => void };

export default function MediaToSound({ close }: Props) {
  const media = useStudio((s) => s.media);
  const [index, next] = useState(0);
  const files = media?.files ?? [];
  const more = index + 1 < files.length;
  const finish = () => (more ? next(index + 1) : close());
  return <Workbench key={index} file={files[index]} {...{ close, finish, more }} />;
}

function Workbench({
  file: initial,
  close,
  finish,
  more,
}: Props & { key?: number; file?: File; finish: () => void; more: boolean }) {
  const [renderer] = useState(() => new SoundRenderer());
  const [base] = useState(() => useAppStore.getState());
  const [entry] = useState(() => editorTarget(base));
  const [draft, change] = useState<Draft>(() => {
    if (initial) {
      const draft = make(medium(initial) ?? 'video', initial);
      const settings = useStudio.getState().media?.settings;
      return settings ? { ...draft, settings: { ...draft.settings, ...settings, output: 'track' } } : draft;
    }
    const cached = entry && memory.get(entry.source.audioBuffer);
    if (cached) return { ...cached, settings: { ...cached.settings, output: 'track' } };
    return base.video ? make('video', base.video.file) : make('image');
  });
  const drafts = useRef<Partial<Record<Medium, Draft>>>({});
  const { source, settings: s } = draft;
  const { kind, file, range } = source;
  const target = s.output === 'track' ? undefined : entry;
  const rate = target?.source.sampleRate ?? 48000;
  const modify = (patch: Partial<Settings>) =>
    change((prev) =>
      (Object.keys(patch) as (keyof Settings)[]).some((k) => patch[k] !== prev.settings[k])
        ? { ...prev, settings: { ...prev.settings, ...patch } }
        : prev,
    );
  function update(patch: Partial<Source>, seconds?: number) {
    change((prev) => ({
      ...prev,
      source: { ...prev.source, ...patch },
      settings: seconds === undefined ? prev.settings : { ...prev.settings, seconds },
    }));
  }
  const { material, pending, error: sourceError, strip, duration } = useSource(source, update);
  const defaultDuration = range ? Math.max(0.1, range.to - range.from) : defaults(kind).seconds;
  const fileInput = useRef<HTMLInputElement>(null);
  const [fileError, warn] = useState('');
  const [issue, fail] = useState('');
  const [deviceError, device] = useState('');
  const [rendered, setResult] = useState<{ draft: Draft; result: Render }>();
  const [progress, report] = useState('');
  const [committing, save] = useState(false);
  const applying = useRef<AbortController>(null);
  const consoleMode = useStudio(onConsole);
  const display = rendered?.result;
  const current = !!display && rendered.draft === draft && !!material && !pending && !sourceError;
  const playback = useAudition(display, target, device);

  useEffect(
    () => () => {
      applying.current?.abort();
      renderer.dispose();
    },
    [renderer],
  );
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    fail('');
    report('');
    if (!material || material.kind !== kind) {
      setResult(undefined);
      return;
    }
    const timer = window.setTimeout(
      async () => {
        try {
          report('Rendering…');
          const result = await renderer.prepare(material, s, target, signal, (n) =>
            report('Rendering · ' + Math.round(100 * n) + '%'),
          );
          if (!signal.aborted) setResult({ draft, result });
        } catch (e) {
          if (!signal.aborted) {
            fail(errorMessage(e));
            setResult(undefined);
          }
        } finally {
          if (!signal.aborted) report('');
        }
      },
      kind === 'text' ? 150 : 85,
    );
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [draft, material, target]);

  function select(kind: Medium, file?: File) {
    if (committing) return;
    drafts.current[source.kind] = draft;
    const next = file
      ? make(kind, file)
      : (drafts.current[kind] ?? make(kind, kind === 'video' ? base.video?.file : undefined));
    playback.stop();
    setResult(undefined);
    device('');
    warn('');
    fail('');
    change({
      ...next,
      settings: { ...next.settings, output: s.output, high: Math.min(upperLimit(rate), next.settings.high) },
    });
  }

  function load(file?: File) {
    if (!file || committing) return;
    const type = medium(file);
    if (!type) {
      playback.stop();
      warn('Choose an image, a video or a plain text file.');
      return;
    }
    select(type, file);
  }
  function drop(e: ReactDragEvent) {
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    e.stopPropagation();
    load(e.dataTransfer.files[0]);
  }

  function chooseOutput(output: Settings['output']) {
    const top = upperLimit(output === 'track' ? 48000 : entry.source.sampleRate);
    const high = Math.min(top, s.high);
    playback.stop();
    setResult(undefined);
    modify({ output, high, low: Math.min(s.low, high - 20) });
  }

  async function apply() {
    if (!readyToCommit || applying.current || !material || useAppStore.getState().isProcessing) return;
    const controller = new AbortController();
    applying.current = controller;
    const { signal } = controller;
    const check = () => {
      signal.throwIfAborted();
      const now = useAppStore.getState();
      if (
        now.documentId !== base.documentId ||
        now.audioHistory[now.currentHistoryIndex] !== entry?.source ||
        (target && (now.selections !== target.regions || now.selectionInverted !== base.selectionInverted))
      )
        throw Error('The recording changed. Reopen Media to sound.');
    };
    playback.stop();
    save(true);
    base.setIsProcessing(true);
    fail('');
    try {
      check();
      const name = file?.name ?? (kind === 'image' ? demo : 'Text');
      const audio = await revision(display, trackName(name, kind), target, signal, (n) =>
        report('Preparing editor · ' + Math.round(n * 100) + '%'),
      );
      check();
      memory.set(audio.audioBuffer, draft);
      if (target) base.pushAudioHistory(audio, { preserveSelections: true });
      else {
        const drop = useStudio.getState().media?.drop;
        base.openFiles([{ audio, placement: drop && { ...drop, dropped: true } }]);
      }
      finish();
    } catch (e) {
      if (!signal.aborted) fail(errorMessage(e));
    } finally {
      applying.current = null;
      base.setIsProcessing(false);
      save(false);
      report('');
    }
  }

  const video = kind === 'video',
    text = kind === 'text';
  const columns = Number(strip?.dataset.columns) || 0;
  const pointer =
    material?.kind === 'video' && s.mapping === 'slit'
      ? 50 + (s.slit - 50) * Number(strip?.dataset.content)
      : undefined;
  const sourceName = file?.name ?? (text ? 'Enter text' : video ? 'Choose a video' : demo);
  const Icon = text ? FileText : video ? Video : ImageIcon;
  const changeFile = () => fileInput.current?.click();
  const readyToCommit =
    current && !committing && !fileError && !display.unchanged && (s.output === 'mask' || display.peak > 0);
  return (
    <Dialog
      title="Media to sound"
      icon={<AudioLines />}
      close={close}
      className="mts"
      locked={committing}
      footer={
        <>
          <label>
            Output
            <select
              aria-label="Output"
              disabled={committing}
              value={s.output}
              onChange={(e) => chooseOutput(e.target.value as Settings['output'])}
            >
              <option value="track">New track</option>
              <option value="layer" disabled={!entry || consoleMode}>
                Layer on clip
              </option>
              <option value="mask" disabled={!entry || consoleMode}>
                Spectral mask
              </option>
            </select>
          </label>
          {more && (
            <button disabled={committing} className="mts-link" onClick={finish}>
              Skip
            </button>
          )}
          <button
            className="mts-link"
            title="Reset mapping"
            aria-label="Reset mapping"
            disabled={committing}
            onClick={() =>
              modify({
                ...defaults(kind),
                output: s.output,
                seconds: defaultDuration,
                high: Math.min(upperLimit(rate), defaults(kind).high),
              })
            }
          >
            <RotateCcw size={16} />
            <span>Reset</span>
          </button>
          {committing ? (
            <button className="utility-button" onClick={() => applying.current?.abort()}>
              Cancel
            </button>
          ) : (
            <button className="utility-button primary" disabled={!readyToCommit} onClick={() => void apply()}>
              {target ? (
                <>
                  <Check size={17} />
                  Apply edit
                </>
              ) : (
                <>
                  <Plus size={17} />
                  Create track
                </>
              )}
            </button>
          )}
        </>
      }
    >
      <fieldset
        className="mts-grid"
        disabled={committing}
        onDrop={drop}
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes('Files')) e.preventDefault();
        }}
      >
        <div className="mts-left">
          <div className="mts-tabs" role="group" aria-label="Source type">
            {tabs.map(([key, label, Glyph]) => (
              <button
                key={key}
                aria-pressed={kind === key}
                onClick={() => {
                  if (kind !== key) select(key);
                }}
              >
                <Glyph size={17} />
                {label}
              </button>
            ))}
          </div>
          <input
            hidden
            aria-label="Choose media for sound"
            type="file"
            ref={fileInput}
            onChange={(e) => {
              load(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
          <div className="mts-file">
            <Icon size={18} />
            <span title={sourceName}>{sourceName}</span>
            <button onClick={changeFile}>
              <FolderOpen size={16} />
              {(text && !file) || (video && !file) ? 'Open' : 'Change'}
            </button>
          </div>
          {fileError && (
            <p role="alert" className="mts-error">
              {fileError}{' '}
              <button type="button" className="mts-link" onClick={() => warn('')}>
                Keep current source
              </button>
            </p>
          )}
          {text ? (
            <textarea
              className="mts-text"
              aria-label="Text to sonify"
              spellCheck={false}
              autoCorrect="off"
              placeholder="Type or paste text, or open a text file."
              value={source.text ?? ''}
              onChange={(e) => {
                warn('');
                update({ text: e.target.value });
              }}
            />
          ) : video && !file ? (
            <button className="mts-drop" onClick={changeFile}>
              <Video size={27} />
              <strong>Choose a video</strong>
              <span>Use the picture only, even in a silent video.</span>
            </button>
          ) : (
            <div className="mts-picture" data-movie={video}>
              <Surface
                label={video ? 'Sampled video frames' : 'Image mapping'}
                player={playback}
                canSeek={!!display}
              >
                {(strip || display?.image) && <Picture image={display?.image} strip={strip} />}
                {pointer !== undefined &&
                  Array.from({ length: columns }, (_, index) => (
                    <i key={index} style={{ left: (index * 100 + pointer) / columns + '%' }} />
                  ))}
              </Surface>
            </div>
          )}
          {video && base.video && file !== base.video.file && (
            <button className="mts-link" onClick={() => select('video', base.video.file)}>
              Use current video
            </button>
          )}
          {video && range && duration > 0 && (
            <>
              <div className="mts-range">
                <label>
                  In
                  <NumberBox
                    label="Video in"
                    value={range.from}
                    min={0}
                    max={Math.max(0, duration - 0.05)}
                    unit="s"
                    step={0.01}
                    change={(from) => {
                      const to = clamp(
                        range.to,
                        Math.min(duration, from + 0.05),
                        Math.min(duration, from + limits.maxSeconds),
                      );
                      update({ range: { from, to } }, Math.max(0.1, to - from));
                    }}
                  />
                </label>
                <label>
                  Out
                  <NumberBox
                    label="Video out"
                    value={range.to}
                    min={Math.min(duration, range.from + 0.05)}
                    max={Math.min(duration, range.from + limits.maxSeconds)}
                    unit="s"
                    step={0.01}
                    change={(to) => update({ range: { from: range.from, to } }, Math.max(0.1, to - range.from))}
                  />
                </label>
              </div>
              <p className="mts-note">
                Picture only · {+duration.toFixed(2)} s
                {duration > limits.maxSeconds ? ' · Choose up to 300 s' : ''}
              </p>
            </>
          )}
          <Preview
            result={display}
            player={playback}
            settings={rendered?.draft.settings ?? s}
            available={current && !committing && !fileError}
            edit={!!target}
            error={sourceError || deviceError || issue}
            status={pending || progress}
          />
        </div>
        <Parameters kind={kind} rate={rate} s={s} set={modify} target={target} resetSeconds={defaultDuration} />
      </fieldset>
    </Dialog>
  );
}
