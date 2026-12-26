import { useLayoutEffect, useState } from 'react';
import { CirclePlus, Eye, Pause, Play, Spline, Trash2, X } from 'lucide-react';
import { midiLatch } from '../../lib/console/midiLanes';
import { automationParameters, curveValue, parameterLabel } from '../../lib/console/automation';
import { clamp, maxTime, stripFor, timecode, withPoint } from '../../lib/console/model';
import { finishChange, session, useConsole } from '../../lib/console/session';
import { transport } from '../../lib/console/transport';
import { Popover } from './Controls';
import { automate } from './desk';
import { writePoints } from './automationEdit';
import { laneGestures, type Target } from './laneGesture';
import './automationMenu.css';

type Request = Target & { at: number };

export function AutomationMenu() {
  const [target, open] = useState<Request>();
  useLayoutEffect(
    () =>
      laneGestures((t) => {
        finishChange();
        open({ ...t, at: clamp(transport().seconds, 0, maxTime) });
      }),
    [],
  );
  return target ? <Choices target={target} close={() => open(undefined)} /> : null;
}

function Choices({ target, close }: { target: Request; close(): void }) {
  const { id, owner, keys, at } = target;
  const [key, choose] = useState(keys[0]);
  const [clearing, confirm] = useState(false);
  const t = useConsole((s) => s.project.tracks.find((track) => track.id === id));
  const lib = useConsole((s) => s.library);
  const strip = t && stripFor(t, lib);
  const params = strip ? automationParameters(t, strip, session().project.tracks) : [];
  const p = params.find((item) => item.key === key);
  useLayoutEffect(() => {
    if (!p) close();
  }, [!!p]);
  if (!p) return null;
  const disabled = strip.bypassed?.[key];
  const data = disabled ?? strip.curves[key] ?? [];
  const count = data.length;
  const on = !disabled && count > 0;
  const value = curveValue(p, data, at);
  const latched = on && midiLatch(t, key, session().project.bpm, at);
  const trim = key === 'gain' || key === 'pan';
  const reveal = () => {
    close();
    const dialog = owner.closest('dialog');
    if (dialog?.open) dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
    automate(id, key);
  };
  const add = () => {
    if (!data.some((point) => Math.abs(point.time - at) <= 1e-6))
      writePoints(id, key, withPoint(data, { time: at, value }));
    close();
  };
  return (
    <Popover title="Parameter automation" className="lane-menu" anchor={target.anchor} close={close}>
      <div className="lane-heading">
        <div>
          <small>
            {t.name} · {p.group}
          </small>
          {keys.length === 1 ? (
            <strong>{p.label}</strong>
          ) : (
            <select
              aria-label="Parameter"
              value={key}
              onChange={(e) => {
                choose(e.target.value);
                confirm(false);
              }}
            >
              {keys.map((k) => (
                <option key={k} value={k}>
                  {params.find((v) => v.key === k)?.label}
                </option>
              ))}
            </select>
          )}
        </div>
        <button onClick={close} aria-label="Dismiss automation menu">
          <X />
        </button>
      </div>
      <div className="lane-status" data-on={on}>
        <span>
          {trim ? 'Trim ' : latched && value !== latched.value ? 'Lane ' : ''}
          {parameterLabel(p, value)}
        </span>
        <span>{count ? (disabled ? 'Off · ' : '') + count + (count === 1 ? ' point' : ' points') : 'Manual'}</span>
      </div>
      {p.timing && (
        <small className="lane-timing">
          {latched &&
            parameterLabel(p, value) !== parameterLabel(p, latched.value) &&
            'Playing ' + parameterLabel(p, latched.value) + ' · '}
          {p.timing === 'note'
            ? 'Read at note onset'
            : p.timing === 'step'
              ? 'Read at each step'
              : p.timing === 'repeat'
                ? 'Read at each repeat'
                : 'Read at each chord'}
        </small>
      )}
      <hr />
      {clearing ? (
        <>
          <button
            className="danger"
            onClick={() => {
              writePoints(id, key, []);
              close();
            }}
          >
            <Trash2 />
            Delete all points
          </button>
          <button onClick={() => confirm(false)}>
            <X />
            Keep curve
          </button>
        </>
      ) : (
        <>
          <button
            className="lane-primary"
            onClick={() => {
              if (disabled) writePoints(id, key, disabled);
              else if (!on) writePoints(id, key, [{ time: at, value: p.value }]);
              reveal();
            }}
          >
            {disabled ? <Play /> : on ? <Eye /> : <Spline />}
            {disabled ? 'Resume automation' : on ? 'Show automation' : 'Automate parameter'}
          </button>
          {!disabled && (
            <button aria-label="Point at playhead" disabled={count >= 50000} onClick={add}>
              <CirclePlus />
              Point at playhead<kbd>{timecode(at, true)}</kbd>
            </button>
          )}
          {on && (
            <button
              onClick={() => {
                writePoints(id, key, data, undefined, true);
                close();
              }}
            >
              <Pause />
              Disable automation
            </button>
          )}
          {!!count && (
            <button onClick={() => confirm(true)}>
              <Trash2 />
              Clear curve…
            </button>
          )}
        </>
      )}
    </Popover>
  );
}
