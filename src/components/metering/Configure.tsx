import { useEffect, useRef } from 'react';
import { Check, RotateCcw, X } from 'lucide-react';
import { meterIds, meters } from '../../lib/metering/catalog';
import { defaultLayout, Layout } from '../../lib/metering/layout';

interface Props {
  layout: Layout;
  change: (layout: Layout) => void;
  close: () => void;
}

export function Configure({ layout, change, close }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = dialog.current;
    el.showModal();
    return () => el.close();
  }, []);

  return (
    <dialog ref={dialog} aria-labelledby="configure-title" className="meter-settings"
      onCancel={close} onClick={event => { if (event.target === dialog.current) close(); }}>
      <div className="settings-inner">
        <div className="settings-heading">
          <h2 id="configure-title">Configure meters</h2>
          <button aria-label="Close settings" className="meter-icon" onClick={close}><X size={20} /></button>
        </div>
        <div className="settings-content">
          <p>Drag a title to move a meter or its lower corner to resize it. You can also focus either handle and use the arrow keys.</p>
          <div className="settings-count">
            <span>{meterIds.length - layout.hidden.length} of {meterIds.length} visible</span>
            <button disabled={!layout.hidden.length} onClick={() => change({ ...layout, hidden: [] })}>Show all</button>
            <button disabled={layout.hidden.length === meterIds.length}
              onClick={() => change({ ...layout, hidden: [...meterIds] })}>Hide all</button>
          </div>
          <div className="settings-options">
            {meterIds.map(id => {
              const hidden = layout.hidden.includes(id);
              return (
                <button key={id} role="switch" aria-checked={!hidden} aria-label={meters[id].name}
                  onClick={() => change({ ...layout, hidden: hidden ? layout.hidden.filter(i => i !== id) : [...layout.hidden, id] })}>
                  <span className="switch-mark">{!hidden && <Check size={15} strokeWidth={3} />}</span>
                  <span><strong>{meters[id].name}</strong><small>{meters[id].description}</small></span>
                </button>
              );
            })}
          </div>
          <p>File readings use playback before the volume control. Reset clears the measurements. Your layout is saved in this browser.</p>
        </div>
        <div className="settings-actions">
          <button className="utility-button" onClick={() => change(defaultLayout())}><RotateCcw size={15} />Restore defaults</button>
          <button className="utility-button primary" onClick={close}>Done</button>
        </div>
      </div>
    </dialog>
  );
}
