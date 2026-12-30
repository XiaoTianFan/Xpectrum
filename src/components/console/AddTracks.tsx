import { useEffect, useId, useState } from 'react';
import { FolderFields, FolderSelect } from './FolderTrack';
import { createFolder } from '../../lib/console/folders';
import { toggleTempo } from './TempoTrack';
import {
  Folder,
  FolderTree,
  Gauge,
  AudioLines,
  Cable,
  FilePlus,
  FolderOpen,
  GitMerge,
  Mic,
  Piano,
  Plus,
  Save,
} from 'lucide-react';
import { commit, insertTracks, useConsole } from '../../lib/console/session';
import { loadSound } from '../../lib/console/sampleJobs';
import { sampleNames, type FactorySample } from '../../lib/console/sampleBank';
import { instrumentPresets } from '../../lib/console/instrument';
import { popup } from '../../lib/console/actions';
import { adjust, desk, insertSource } from './desk';
import { Dialog } from './Controls';

const kinds = [
  ['audio', 'Audio', AudioLines],
  ['instrument', 'Instrument', Piano],
  ['bus', 'Bus', GitMerge],
  ['aux', 'Aux', Cable],
  ['folder', 'Folder', Folder],
  ['summing', 'Bus folder', FolderTree],
  ['tempo', 'Tempo', Gauge],
] as const;
const groups = Array.from(new Set(instrumentPresets.map((p) => p.group)));

export function AddTracks({ mixer = false, instrument = false }: { mixer?: boolean; instrument?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className={instrument ? 'utility-button' : mixer ? 'desk-action' : 'desk-action compact add-lane'}
        aria-label={instrument ? 'Add instrument' : mixer ? 'Add mixer tracks' : 'Add tracks'}
        title="Add tracks"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <Plus size={19} />
        {instrument && 'Add instrument'}
      </button>
      {open && <TrackDialog instrument={instrument} close={() => setOpen(false)} />}
    </>
  );
}

function TrackDialog({ close, instrument }: { close: () => void; instrument: boolean }) {
  const library = useConsole((s) => s.library);
  const available = useConsole((s) => Math.min(64, 512 - s.project.tracks.length));
  const [kind, setKind] = useState<(typeof kinds)[number][0]>(instrument ? 'instrument' : 'audio');
  const [members, selectMembers] = useState<string[]>([]);
  const [parent, chooseParent] = useState('');
  const isFolder = kind === 'folder' || kind === 'summing';
  const [amount, setAmount] = useState('1');
  const [channels, setChannels] = useState<1 | 2>(2);
  const [name, setName] = useState('');
  const [preset, setPreset] = useState(instrumentPresets[0].id);
  const [useSampler, sampling] = useState(false);
  const [sample, sound] = useState<FactorySample>('glass');
  const [source, select] = useState('');
  const id = useId();
  const items = Array.from(library.values()).filter((t) => !t.print);
  const count = Number(amount);
  const using = kind === 'instrument' && useSampler;
  const [prepared, ready] = useState<{ which: FactorySample; sound: Awaited<ReturnType<typeof loadSound>> }>();
  const [failed, error] = useState('');
  useEffect(() => {
    error('');
    if (!using || prepared?.which === sample) return;
    const job = new AbortController();
    loadSound(sample, job.signal)
      .then((sound) => {
        if (!job.signal.aborted) ready({ which: sample, sound });
      })
      .catch((e) => {
        if (!job.signal.aborted) error(e instanceof Error ? e.message : 'Unable to prepare sample.');
      });
    return () => job.abort();
  }, [using, sample, prepared]);
  const preparing = using && prepared?.which !== sample;
  const hasTempo = useConsole((s) => !!s.project.tempo);
  const valid =
    isFolder || kind === 'tempo' || (!preparing && Number.isInteger(count) && count >= 1 && count <= available);
  const make = () => {
    if (!valid) return;
    if (kind === 'tempo') {
      toggleTempo(true);
      close();
      return;
    }
    if (isFolder) {
      try {
        let reveal = '';
        commit(kind === 'summing' ? 'Add bus folder' : 'Add folder', (p) => {
          const result = createFolder(p, kind === 'summing', { members, name });
          reveal = result.folder.id;
          return result.project;
        });
        adjust({
          reveal,
          pane: desk().pane === 'mixer' ? 'both' : desk().pane,
          ...(kind === 'summing' && { showOutputs: true }),
        });
        close();
      } catch (e) {
        error((e as Error).message);
      }
      return;
    }
    const tracks = insertTracks(
      kind,
      count,
      channels,
      name,
      using ? undefined : preset,
      using ? prepared.sound : undefined,
      parent,
    );
    if (!tracks.length) return;
    const piano = kind === 'instrument';
    adjust({
      ...((kind === 'aux' || kind === 'bus') && { showOutputs: true }),
      bottom: piano ? 'piano' : 'mixer',
      ...(piano && { keys: true }),
      reveal: tracks[0].id,
      pane: piano
        ? desk().pane === 'mixer' || document.querySelector('.desk-panels')?.clientHeight < 345
          ? 'mixer'
          : 'both'
        : desk().pane,
    });
    close();
  };
  return (
    <Dialog
      title="Add tracks"
      icon={<Plus />}
      className="track-dialog"
      close={close}
      footer={
        <>
          <button className="desk-button" type="button" onClick={close}>
            Cancel
          </button>
          <button className="desk-button desk-primary" type="submit" form={id} disabled={!valid}>
            {isFolder ? (
              kind === 'summing' ? (
                'Add bus folder'
              ) : (
                'Add folder'
              )
            ) : kind === 'tempo' ? (
              hasTempo ? (
                'Show tempo track'
              ) : (
                'Add tempo track'
              )
            ) : (
              <>
                Add {valid ? count : ''} {count === 1 ? 'track' : 'tracks'}
              </>
            )}
          </button>
        </>
      }
    >
      <form
        id={id}
        onSubmit={(event) => {
          event.preventDefault();
          make();
        }}
      >
        <div role="group" aria-label="Track type" className="track-kinds">
          {kinds.map(([k, label, Icon]) => (
            <button
              key={k}
              type="button"
              aria-pressed={kind === k}
              onClick={() => {
                setKind(k);
                error('');
              }}
            >
              <Icon size={23} strokeWidth={1.7} />
              {label}
            </button>
          ))}
        </div>
        {isFolder ? (
          <>
            <FolderFields {...{ members, name }} select={selectMembers} rename={setName} summing={kind === 'summing'} />
            {failed && <span role="alert">{failed}</span>}
          </>
        ) : kind === 'tempo' ? (
          <p className="tempo-track-info">
            <strong>One tempo for the session</strong>Draw a curve or add individual tempo changes. MIDI follows
            automatically. Audio stays fixed until you enable Tempo follow on its channel.
          </p>
        ) : (
          <>
            <div className="track-options">
              <label>
                Number of tracks
                <input
                  type="number"
                  min={1}
                  max={available}
                  step={1}
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                />
              </label>
              <label>
                Channels
                <select value={channels} onChange={(e) => setChannels(+e.target.value === 1 ? 1 : 2)}>
                  <option value={1}>Mono</option>
                  <option value={2}>Stereo</option>
                </select>
              </label>
            </div>
            {kind === 'instrument' && (
              <div className="instrument-types" role="group" aria-label="Instrument type">
                <button type="button" aria-pressed={!useSampler} onClick={() => sampling(false)}>
                  Synthesizer
                </button>
                <button type="button" aria-pressed={useSampler} onClick={() => sampling(true)}>
                  Sampler
                </button>
              </div>
            )}
            {kind === 'instrument' && useSampler && (
              <label>
                Starting sample
                <select value={sample} onChange={(e) => sound(e.target.value as FactorySample)}>
                  {Object.entries(sampleNames).map(([id, name]) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
                </select>
                <span className="studio-note" role="status">
                  {failed ||
                    (preparing
                      ? 'Preparing instrument…'
                      : 'Open Sampler to replace this sound with a session clip or a local file.')}
                </span>
              </label>
            )}
            {kind === 'instrument' && !useSampler && (
              <label>
                Instrument preset
                <select value={preset} onChange={(e) => setPreset(e.target.value)}>
                  {groups.map((g) => (
                    <optgroup key={g} label={g}>
                      {instrumentPresets
                        .filter((p) => p.group === g)
                        .map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                    </optgroup>
                  ))}
                </select>
              </label>
            )}
            <label>
              Track name
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Automatic" maxLength={200} />
            </label>
            <FolderSelect value={parent} choose={chooseParent} />
            {!valid && (
              <span role="alert">
                {available > 0
                  ? 'Enter a whole number from 1 to ' + available + '.'
                  : 'This session has reached 512 tracks.'}
              </span>
            )}
          </>
        )}
      </form>
      <div className="track-files">
        <button
          className="desk-button"
          onClick={() => {
            close();
            (document.getElementById('workspace-file-input') as HTMLInputElement)?.click();
          }}
        >
          <FolderOpen size={16} />
          Open files
        </button>
        <button
          className="desk-button"
          aria-label="Record audio"
          onClick={() => {
            close();
            popup('record');
          }}
        >
          <Mic size={16} />
          Record
        </button>
        <button
          className="desk-button"
          onClick={() => {
            close();
            popup('save');
          }}
        >
          <Save size={16} />
          Save session
        </button>
      </div>
      {!!items.length && (
        <div className="track-source">
          <select aria-label="Source to place" value={source} onChange={(e) => select(e.target.value)}>
            <option value="">Open recordings</option>
            {items.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
          <button
            className="desk-button"
            disabled={!source}
            onClick={() => {
              insertSource(+source);
              close();
            }}
          >
            <FilePlus size={16} />
            Place at playhead
          </button>
        </div>
      )}
    </Dialog>
  );
}
