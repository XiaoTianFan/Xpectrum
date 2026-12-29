import { lazy, Suspense, useState, useSyncExternalStore } from 'react';
import { Bot } from 'lucide-react';
import { snapshot, subscribe } from '../../agent/linkState';

const Dialog = lazy(() => import('./AgentDialog'));

export function AgentButton() {
  // The tour can show connection instructions. Pairing still needs explicit approval.
  const [open, setOpen] = useState(() => window.location.hash === '#connect-agent');
  const close = () => {
    setOpen(false);
    if (location.hash === '#connect-agent') history.replaceState(history.state, '', location.pathname + location.search);
  };
  const { phase, task, review: editor, consoleReview, error } = useSyncExternalStore(subscribe, snapshot);
  const review = editor ?? consoleReview;
  const online = phase === 'connected';
  const label = review ? 'Review' : online ? 'Paired' : phase === 'idle' ? 'Agent' : 'Connecting';
  return (
    <>
      <button
        type="button"
        className="agent-button"
        aria-haspopup="dialog"
        data-phase={phase}
        data-review={!!review}
        data-error={!!error}
        title={
          task
            ? task.name + ' · ' + Math.round(task.progress * 100) + '%'
            : review
              ? 'Review agent preview'
              : online
                ? 'Manage agent access'
                : 'Connect an agent'
        }
        aria-label={review ? 'Review agent preview' : online ? 'Manage agent connection' : 'Connect agent'}
        onClick={() => setOpen(true)}
      >
        <Bot size={18} aria-hidden="true" />
        <span>{label}</span>
        {(online || error) && <i aria-hidden="true" />}
      </button>
      {open && (
        <Suspense fallback={null}>
          <Dialog close={close} />
        </Suspense>
      )}
    </>
  );
}
