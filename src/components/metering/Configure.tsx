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
          <p>Drag a title onto the upper or lower half of another chart to stack meters. Drop on a title or side edge to move a meter out. Drag a lower corner to resize or adjust a split.</p>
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
          <p>Arrow keys move or resize the focused handle. Shift + ↑ or ↓ on a title stacks with the previous or next meter. Restoring the layout keeps your meter settings.</p>
        </div>
        <div className="settings-actions">
          <button className="utility-button" onClick={() => change(defaultLayout())}><RotateCcw size={15} />Restore defaults</button>
          <button className="utility-button primary" onClick={close}>Done</button>
        </div>
      </div>
    </dialog>
  );
}
