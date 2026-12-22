import { useEffect, useRef, useState, type RefObject } from 'react';
import { Download, FilePlus, FolderOpen, FolderSync, Headphones, Mic, Save, SlidersVertical } from 'lucide-react';
import { ExportDialog } from '../ExportDialog';
import { encodePcmWav } from '../../lib/exportAudio';
import { MASTER, timecode, type Project } from '../../lib/console/model';
import { useConsole } from '../../lib/console/session';
import { mixRate, useTransport } from '../../lib/console/transport';
import { warmMixdown } from '../../lib/console/prepare';
import { useStudio, onConsole, newSession, openSession, popup, saveSession, mixdown } from '../../lib/console/actions';
import { Dialog, Popover } from './Controls';
import AudioSetup from './AudioSetup';
import './dialogs.css';

const close = () => popup(null);
function Mixdown() {
  useEffect(warmMixdown, []);
  const project = useConsole((s) => s.project);
  const [track, setTrack] = useState(MASTER);
  const [rate, setRate] = useState(mixRate);
  const [range, setRange] = useState(false);
  const [tail, setTail] = useState<Project['tail']>(project.tail);
  return (
    <Dialog
      title="Mixdown"
      icon={<SlidersVertical />}
      close={close}
      footer={
        <>
          <button className="utility-button" onClick={close}>
            Cancel
          </button>
          <button className="utility-button primary" onClick={() => mixdown(track, rate, range, tail)}>
            Render and export
          </button>
        </>
      }
    >
      <div className="device-grid">
        <label className="field-wide">
          Channel
          <select value={track} onChange={(e) => setTrack(e.target.value)}>
            {project.tracks.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field-wide">
          Range
          <select value={range ? 'range' : 'all'} onChange={(e) => setRange(e.target.value === 'range')}>
            <option value="all">Entire timeline</option>
            {project.range && (
              <option value="range">
                {timecode(project.range.start, true)} – {timecode(project.range.end, true)}
              </option>
            )}
          </select>
        </label>
        <label>
          Render rate
          <select value={rate} onChange={(e) => setRate(+e.target.value)}>
            {[...new Set([44100, 48000, 88200, 96000, rate])]
              .sort((a, b) => a - b)
              .map((n) => (
                <option key={n} value={n}>
                  {n / 1000} kHz
                </option>
              ))}
          </select>
        </label>
        <label>
          Effect tails
          <select
            value={tail}
            disabled={range}
            onChange={(e) => setTail(e.target.value === 'auto' ? 'auto' : +e.target.value)}
          >
            <option value="auto">Automatic</option>
            <option value={0}>Trim to clips</option>
            {[1, 2, 5, 10, 20, 30].map((n) => (
              <option key={n} value={n}>
                Add {n} s
              </option>
            ))}
          </select>
        </label>
        <p className="field-wide studio-note">
          Includes faders, inserts, mutes and solos. Monitor volume and the metronome stay out of the mix.
        </p>
      </div>
    </Dialog>
  );
}

function SaveSession() {
  const [title, rename] = useState(useConsole((s) => s.title));
  const [template, setTemplate] = useState(false);
  return (
    <Dialog
      title="Save session"
      icon={<Save />}
      close={close}
      footer={
        <>
          <button className="utility-button" onClick={close}>
            Cancel
          </button>
          <button
            className="utility-button primary"
            disabled={!title.trim()}
            onClick={() => saveSession(title.trim(), template)}
          >
            <Download size={16} />
            {template ? 'Save template' : 'Save session'}
          </button>
        </>
      }
    >
      <label>
        Session name
        <input type="text" maxLength={120} value={title} onChange={(e) => rename(e.target.value)} />
      </label>
      <label>
        <input type="checkbox" checked={template} onChange={(e) => setTemplate(e.target.checked)} />
        Mixer template only
      </label>
      <p className="studio-note">
        {template
          ? 'Keep channel names, input assignments, routing, effects and tempo. Audio, clips, automation and markers are excluded. Open the template with Open session.'
          : 'The local .xpectrum file includes your arrangement, mixer, video timing and current audio in 32-bit float. Relink original videos when reopening. Device access and undo history stay in this tab.'}
      </p>
    </Dialog>
  );
}

function Recovery() {
  const recovery = useTransport((s) => s.recovery);
  if (!recovery.length) return null;
  return (
    <div className="studio-recovery" role="alert">
      Keep a backup of the captured audio
      {recovery.map((take, i) => (
        <button
          key={i}
          className="studio-link"
          onClick={() => {
            const a = document.createElement('a');
            a.href = URL.createObjectURL(new Blob([encodePcmWav(take.audio, 32)], { type: 'audio/wav' }));
            a.download = take.name + '.wav';
            a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 60000);
          }}
        >
          Save {take.name}
        </button>
      ))}
      <button
        className="studio-link"
        onClick={() => {
          if (confirm('Discard the recovery audio?')) useTransport.setState({ recovery: [] });
        }}
      >
        Dismiss
      </button>
    </div>
  );
}

export function StudioDialogs({ fileInput }: { fileInput: RefObject<HTMLInputElement> }) {
  const { popup: panel, anchor, busy, exportMix } = useStudio();
  const consoleMode = useStudio(onConsole);
  const project = useRef<HTMLInputElement>(null);
  const saving = useTransport((s) => (s.phase === 'saving' ? Math.round(s.progress * 100) : null));
  useEffect(() => {
    if (!panel) return;
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('dialog[open]')) close();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [panel]);
  return (
    <>
      <input
        type="file"
        aria-label="Open Xpectrum session"
        hidden
        ref={project}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) void openSession(file);
        }}
      />
      {panel === 'open' && (
        <Popover title="Open" anchor={anchor} close={close}>
          <button
            onClick={() => {
              close();
              fileInput.current?.click();
            }}
          >
            <FolderOpen />
            Open files
          </button>
          <button onClick={() => popup('record')}>
            <Mic />
            Record audio
          </button>
          <button onClick={() => popup('io')}>
            <Headphones />
            Audio I/O
          </button>
          <hr />
          <button
            onClick={() => {
              close();
              project.current?.click();
            }}
          >
            <FolderSync />
            Open session
          </button>
          <button onClick={() => popup('save')}>
            <Save />
            Save session
          </button>
          <button onClick={newSession}>
            <FilePlus />
            New session
          </button>
        </Popover>
      )}
      {(panel === 'io' || panel === 'record') && <AudioSetup record={panel === 'record'} consoleMode={consoleMode} />}
      {panel === 'save' && <SaveSession />}
      {panel === 'mixdown' && <Mixdown />}
      {exportMix && (
        <ExportDialog
          audio={exportMix}
          selections={[]}
          mix
          close={() => useStudio.setState({ exportMix: undefined })}
        />
      )}
      {(busy || saving !== null) && (
        <div className="processing-overlay import-progress" role="status">
          <span className="import-spinner" />
          <strong>
            {busy?.label ?? 'Opening recording'} · {busy?.progress ?? saving}%
          </strong>
          {busy && (
            <button className="utility-button" onClick={() => busy.controller.abort()}>
              Cancel
            </button>
          )}
        </div>
      )}
      <Recovery />
    </>
  );
}
