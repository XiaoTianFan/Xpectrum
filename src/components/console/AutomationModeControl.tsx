import { memo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Spline } from 'lucide-react';
import { recorder, useConsole } from '../../lib/console/session';
import { automationModes, type AutomationMode } from '../../lib/console/automationTake';
import { modeFor } from '../../lib/console/automationRecorder';
import { Popover } from './Popover';
import './automationMode.css';

const labels: Record<AutomationMode, [string, string]> = {
  read: ['Read', 'Follow saved curves during playback.'],
  touch: ['Touch', 'Record while adjusting. Return to the curve over 120 ms.'],
  latch: ['Latch', 'Hold each control at its last value until playback stops.'],
  write: ['Write', 'Overwrite all active curves as playback advances. Returns to Read on stop.'],
};

export const AutomationModeControl = memo(function AutomationModeControl({
  id,
  name,
  onChoose,
}: {
  id: string;
  name: string;
  onChoose?: () => void;
}) {
  const [anchor, show] = useState<DOMRect>();
  const mode = useConsole((s) => modeFor(s, id));
  const count = useConsole((s) => s.writing[id]?.length ?? 0);
  const [label, hint] = labels[mode];
  const description = count ? 'Writing ' + count + (count > 1 ? ' controls' : ' control') : hint;
  return (
    <>
      <button
        type="button"
        className="automation-mode"
        aria-label={'Automation mode · ' + name}
        aria-description={label + ' · ' + description}
        aria-haspopup="dialog"
        aria-expanded={!!anchor}
        title={'Automation · ' + label + ' · ' + description}
        data-automation-mode={mode}
        data-writing={count > 0}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          show(e.currentTarget.getBoundingClientRect());
        }}
      >
        <i aria-hidden="true" />
        <span>
          {label[0]}
          <span>{label.slice(1)}</span>
        </span>
        <ChevronDown size={12} />
      </button>
      {anchor &&
        createPortal(
          <Popover title="Track automation" className="mode-menu" anchor={anchor} close={() => show(undefined)}>
            <div className="mode-heading">
              <Spline size={15} /> Automation <span>{name}</span>
            </div>
            {automationModes.map((key) => (
              <button
                key={key}
                type="button"
                aria-label={labels[key][0]}
                aria-pressed={key === mode}
                data-automation-mode={key}
                onClick={(e) => {
                  e.stopPropagation();
                  recorder.mode(id, key);
                  show(undefined);
                  onChoose?.();
                }}
              >
                <span>
                  <strong>{labels[key][0]}</strong>
                  <small>{labels[key][1]}</small>
                </span>
                {key === mode && <Check size={16} />}
              </button>
            ))}
          </Popover>,
          document.body,
        )}
    </>
  );
});
