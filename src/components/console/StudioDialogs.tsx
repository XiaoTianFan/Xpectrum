import { lazy, Suspense, useEffect, useRef, useState, type RefObject } from 'react';
import {
  AudioLines,
  Download,
  FilePlus,
  FolderOpen,
  FolderSync,
  Headphones,
  LayoutTemplate,
  Mic,
  Save,
} from 'lucide-react';
import { Mixdown } from './Mixdown';
import { OpenDemo, OpeningDemo } from './OpenDemo';
import { encodePcmWav } from '../../lib/exportAudio';
import { useConsole } from '../../lib/console/session';
import { useTransport } from '../../lib/console/transport';
import { useStudio, onConsole, newSession, openSession, popup, saveSession } from '../../lib/console/actions';
import { Dialog, Popover } from './Controls';
import AudioSetup from './AudioSetup';
import './dialogs.css';

const close = () => popup(null);
const MediaToSound = lazy(() => import('../sonify/MediaToSound'));
const TemplateChooser = lazy(() => import('./TemplateChooser'));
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
  const { popup: panel, anchor, busy } = useStudio();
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
          <button onClick={() => popup('sonify')}>
            <AudioLines />
            Media to sound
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
          <OpenDemo />
          <button onClick={() => popup('templates')}>
            <LayoutTemplate />
            New from template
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
      {(panel === 'io' || panel === 'record' || panel === 'take') && (
        <AudioSetup record={panel !== 'io'} quick={panel === 'take'} consoleMode={consoleMode} />
      )}
      {panel === 'save' && <SaveSession />}
      {panel === 'templates' && (
        <Suspense
          fallback={
            <Dialog close={close} title="New from template">
              Opening…
            </Dialog>
          }
        >
          <TemplateChooser close={close} />
        </Suspense>
      )}
      {panel === 'sonify' && (
        <Suspense
          fallback={
            <Dialog close={close} title="Media to sound">
              Opening…
            </Dialog>
          }
        >
          <MediaToSound close={close} />
        </Suspense>
      )}
      {panel === 'mixdown' && <Mixdown />}
      {busy?.demo ? (
        <OpeningDemo detail={busy.demo} percent={busy.progress} cancel={() => busy.controller.abort()} />
      ) : (
        (busy || saving !== null) && (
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
        )
      )}
      <Recovery />
    </>
  );
}
