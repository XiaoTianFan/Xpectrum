import { lazy, Suspense, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ArrowUpRight, Bot, Check, Copy, Download, Headphones, Link2, LoaderCircle, Unlink, X } from 'lucide-react';
import { snapshot, subscribe, update, type Access } from '../../agent/linkState';
import { connect, disconnect } from '../../agent/tabLink';
import './agent.css';

const Review = lazy(() => import('./Review'));
const help = 'https://github.com/XiaoTianFan/Xpectrum/blob/master/docs/CONNECT.md';
const accessNotes = {
  inspect: 'Read tracks, MIDI notes, routing, automation, live values, analysis and graphs.',
  preview: 'Inspect, select regions and propose Editor or Console changes. You decide what to apply.',
  edit: 'Edit tracks, play keys and record automation. Only you can start a microphone or MIDI take.',
};
const guide = 'https://xpectrum.xiaotianfanx.com/agent/connect.txt';
const download = 'https://xpectrum.xiaotianfanx.com/agent/xpectrum.mjs';
const briefs = {
  shared: [
    'Help me work in the Xpectrum tab already open on this computer. Keep it open. Do not reload it.',
    'If you have the local Xpectrum MCP tools, call xpectrum_pair.',
    'Otherwise, if you have a local shell on this computer, reuse the self-updating helper or follow ' +
      guide +
      ' to download and verify ' +
      download +
      ' and run node xpectrum.mjs --pair --serve with Node 22+.',
    'Keep the process running. Keep the loopback URL and bearer token private. Give me only the XPT pairing code.',
    'Wait for me to approve in Agent → This tab. Check the connection and granted permissions, then read state and console_state.',
    'Check console_parameters for each control and console_monitor for live readings. Stage timed changes with console_edit and ride. Use live controls only when I ask.',
    'Use structured Xpectrum tools. Leave edits as previews unless I ask you to apply them. Do not share my files.',
  ].join(' '),
  separate: [
    'Use a fresh Xpectrum session with the files I authorize in your environment. Do not clone a repository.',
    'If you can run JavaScript inside your own browser, open https://xpectrum.xiaotianfanx.com/agent/ and use window.xpectrum after awaiting its ready promise.',
    'Otherwise reuse the self-updating helper or follow ' +
      guide +
      ' to download and verify ' +
      download +
      ' and run the standalone helper with Node 22+, Chrome or Chromium, and --input for each authorized file.',
    'Use console_presets and console_parameters to discover instruments and controls. Prefer console_edit with ride for timed automation.',
    'Use MCP or --batch for JSON operations. Inspect state and console_state, then measure before and after. Preserve my originals and save only to new files. Do not upload recordings.',
  ].join(' '),
};
function CopyText({ command, label }: { command: string; label?: string }) {
  const [status, setStatus] = useState('');
  useEffect(() => setStatus(''), [command]);
  useEffect(() => {
    if (status !== 'Copied') return;
    const timer = setTimeout(() => setStatus(''), 2500);
    return () => clearTimeout(timer);
  }, [status]);
  return (
    <div className={label ? 'agent-brief' : 'agent-command'}>
      {!label && <code>{command}</code>}
      <button
        type="button"
        aria-label={label || 'Copy command'}
        title={label || 'Copy command'}
        className={label && 'agent-secondary'}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(command);
            setStatus('Copied');
          } catch {
            setStatus('Select text to copy');
          }
        }}
      >
        {status === 'Copied' ? <Check size={16} /> : <Copy size={16} />}
        {label && <span role="status">{status || label}</span>}
      </button>
      {status && !label && <span role="status">{status}</span>}
      {label && status === 'Select text to copy' && (
        <textarea readOnly aria-label="Agent instructions" value={command} onFocus={(event) => event.target.select()} />
      )}
    </div>
  );
}

function Setup({ headless }: { headless: boolean }) {
  const [rest, setRest] = useState(false);
  // Bypass a previous release's service-worker snapshot when the user
  // downloads the new client before initializing tools in this tab.
  const status = window.xpectrum?.status;
  const helper =
    '/agent/xpectrum.mjs' +
    (status?.build && status.phase !== 'ready' && navigator.onLine ? '?xpectrum-build=' + status.build : '');
  const command = [
    'node xpectrum.mjs',
    headless ? '' : '--pair',
    rest ? '--serve' : '',
    headless ? '--input "take.wav"' : '',
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <div className="agent-setup">
      <div className="agent-line">
        <a href={helper} download="xpectrum.mjs">
          <Download size={15} />
          Download helper
        </a>
        <a href={help} target="_blank" rel="noopener noreferrer">
          Setup guide
          <ArrowUpRight size={14} />
        </a>
      </div>
      <CopyText
        label={headless ? 'Copy instructions for an autonomous agent' : 'Copy instructions for a local agent'}
        command={headless ? briefs.separate : briefs.shared}
      />
      <p>
        The helper checks for signed updates each time it starts. Replace older copies without <code>--version</code>{' '}
        once.
      </p>
      <details open={headless}>
        <summary>{headless ? 'Start a headless editor' : 'Manual setup'}</summary>
        <p>
          {headless
            ? 'The helper opens the deployed app in a fresh browser and loads your local file. Use Node 22 or later and Chrome or Chromium.'
            : 'Run the helper on this computer with Node 22 or later. No extension required.'}
        </p>
        <label className="agent-line">
          Interface
          <select value={rest ? 'http' : 'mcp'} onChange={(e) => setRest(e.target.value === 'http')}>
            <option value="mcp">MCP · stdio</option>
            <option value="http">Local HTTP</option>
          </select>
        </label>
        <CopyText command={command} />
        <p>
          {rest
            ? 'Run in the download folder. Keep the terminal open and the bearer token private.'
            : 'In your MCP client, set node as the command. Add the full helper path and each following argument separately.'}{' '}
          {headless
            ? 'Replace take.wav with your file path.'
            : rest
              ? 'Paste the pairing code printed in the terminal.'
              : 'Ask the agent to call xpectrum_pair.'}
        </p>
      </details>
    </div>
  );
}

function PairForm() {
  const [mode, setMode] = useState<'shared' | 'new'>('shared');
  const [code, setCode] = useState('');
  const [access, setAccess] = useState<Access>('preview');
  const [media, setMedia] = useState(false);
  const { error } = useSyncExternalStore(subscribe, snapshot);
  return (
    <>
      <div className="agent-switch" role="group" aria-label="Workspace">
        <button aria-pressed={mode === 'shared'} onClick={() => setMode('shared')}>
          This tab
        </button>
        <button aria-pressed={mode === 'new'} onClick={() => setMode('new')}>
          New session
        </button>
      </div>
      {mode === 'new' ? (
        <>
          <p>Give a desktop or cloud agent its own workspace. Your open tracks and edit history stay here.</p>
          <Setup headless />
          <a href="/agent/" target="_blank" rel="noopener noreferrer" className="agent-secondary">
            Open separate workspace <ArrowUpRight size={16} />
          </a>
        </>
      ) : (
        <>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              connect(code, { access, media });
            }}
          >
            <label htmlFor="agent-code">Pairing code</label>
            <p>Paste the code from your local agent. Use the instructions below to get started.</p>
            <input
              id="agent-code"
              type="text"
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              placeholder="XPT-…"
              value={code}
              maxLength={80}
              required
              onChange={(e) => {
                setCode(e.target.value);
                if (error) update({ error: undefined });
              }}
            />
            {error && <p role="alert">{error}</p>}
            <fieldset>
              <legend>Access to all tracks in this tab</legend>
              <div className="agent-switch">
                {(['inspect', 'preview', 'edit'] as const).map((level) => (
                  <button key={level} type="button" aria-pressed={access === level} onClick={() => setAccess(level)}>
                    {level[0].toUpperCase() + level.slice(1)}
                  </button>
                ))}
              </div>
              <p>{accessNotes[access]}</p>
            </fieldset>
            <label className="agent-check">
              <input type="checkbox" checked={media} onChange={(e) => setMedia(e.target.checked)} />
              <Headphones size={16} />
              Share WAV clips {access === 'edit' ? 'and exports, including complete project files' : ''}
            </label>
            <p>
              All modes share MIDI, settings, measurements and graphs. Your client may send results to its AI provider.
            </p>
            <button className="agent-primary" disabled={!code.trim()}>
              <Link2 size={17} />
              Connect to this tab
            </button>
          </form>
          <Setup headless={false} />
        </>
      )}
    </>
  );
}

function Preparing() {
  const [, render] = useState(0);
  const { phase } = useSyncExternalStore(subscribe, snapshot);
  useEffect(() => {
    const interval = setInterval(() => render((n) => n + 1), 250);
    return () => clearInterval(interval);
  }, []);
  const { assets, completed, bytes } = window.xpectrum.status;
  return (
    <div className="agent-progress" role="status">
      <b>
        <LoaderCircle className="animate-spin" size={18} />
        {phase === 'preparing' ? 'Preparing the editor' : 'Connecting to the helper'}
      </b>
      <p>
        {phase === 'preparing'
          ? assets
            ? `${completed} of ${assets} files ready · ${(bytes / 1e6).toFixed(1)} MB in total`
            : 'Preparing local tools and models…'
          : 'Allow local network access if your browser asks.'}
      </p>
      {phase === 'preparing' && assets && <progress max={assets} value={completed} />}
      <button className="agent-secondary" onClick={disconnect}>
        Cancel
      </button>
    </div>
  );
}
function Connected() {
  const { grant, task, activity } = useSyncExternalStore(subscribe, snapshot);
  return (
    <>
      <div className="agent-line">
        <strong className="agent-on">Connected · {grant.access}</strong>
        <button className="agent-disconnect" onClick={disconnect}>
          <Unlink size={15} />
          Disconnect
        </button>
      </div>
      <p>
        {accessNotes[grant.access]} {grant.media ? 'Audio sharing is on.' : 'WAV and file exports are off.'}
      </p>
      {task && (
        <div role="status">
          <div className="agent-line">
            <b>{task.name}</b>
            <span>{Math.round(task.progress * 100)}%</span>
          </div>
          <progress max={1} value={task.progress} />
        </div>
      )}
      <section aria-label="Recent activity">
        <b>Recent activity</b>
        <ol className="agent-history">
          {activity.map((entry, i) => (
            <li key={entry.time + '-' + i} data-failed={entry.failed}>
              <span>{entry.label}</span>
              <time>{new Date(entry.time).toLocaleTimeString()}</time>
            </li>
          ))}
        </ol>
      </section>
      <small>Close this panel to keep working together. Disconnect to revoke access.</small>
    </>
  );
}

export default function AgentDialog({ close }: { close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const { phase, review, consoleReview } = useSyncExternalStore(subscribe, snapshot);
  useEffect(() => {
    const dialog = ref.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      className="agent-dialog"
      ref={ref}
      aria-labelledby="agent-title"
      onCancel={close}
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div className="agent-content">
        <header>
          <Bot size={23} />
          <h2 id="agent-title">
            {phase === 'idle' && !review && !consoleReview ? 'Connect an agent' : 'Agent session'}
          </h2>
          <button onClick={close} aria-label="Close agent panel">
            <X size={19} />
          </button>
        </header>
        {consoleReview && (
          <Suspense fallback={<p>Preparing Console review…</p>}>
            <Review key={consoleReview.id} review={consoleReview} changes={consoleReview.changes} />
          </Suspense>
        )}
        {review && (
          <Suspense fallback={<p>Preparing review…</p>}>
            <Review key={review.id} review={review} />
          </Suspense>
        )}
        {phase === 'idle' ? <PairForm /> : phase === 'connected' ? <Connected /> : <Preparing />}
      </div>
    </dialog>
  );
}
