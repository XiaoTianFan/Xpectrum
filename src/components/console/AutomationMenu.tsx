import { useLayoutEffect, useState } from 'react';
import { CirclePlus, Eye, Pause, Play, Spline, Trash2, X } from 'lucide-react';
import { automationParameters, curveValue, parameterLabel, readingAt, withLane } from '../../lib/console/automation';
import { clamp, maxTime, stripFor, timecode, withPoint } from '../../lib/console/model';
import { change, finishChange, session, useConsole } from '../../lib/console/session';
import { transport } from '../../lib/console/transport';
import { Popover } from './Controls';
import { adjust, automate, needsLive, useDesk } from './desk';
import { writePoints } from './automationEdit';
import { laneGestures, type Target } from './laneGesture';
import './automationMenu.css';

type Request = Target & { at: number };

export function AutomationMenu() {
  const [target, open] = useState<Request>();
  const switchTo = useDesk((s) => s.sourceLane);
  useLayoutEffect(() => {
    if (!switchTo) return;
    adjust({ sourceLane: undefined });
    open({
      id: switchTo.id,
      keys: [switchTo.key],
      owner: document.body,
      anchor: new DOMRect(innerWidth / 2 - 132, Math.max(10, innerHeight / 2 - 125), 0, 0),
      at: clamp(transport().seconds, 0, maxTime),
    });
  }, [switchTo]);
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
  const printed = needsLive(id, key);
  const strip = t && (printed ? t.mix : stripFor(t, lib));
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
  const { current, lane } = readingAt(t, strip, p, session().project.bpm, at);
  const value = disabled ? curveValue(p, data, at) : lane;
  const differs = on && parameterLabel(p, value) !== parameterLabel(p, current);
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
          {trim ? 'Trim ' : differs ? 'Lane ' : ''}
          {parameterLabel(p, value)}
        </span>
        <span>{count ? (disabled ? 'Off · ' : '') + count + (count === 1 ? ' point' : ' points') : 'Manual'}</span>
      </div>
      {trim && (
        <small className="lane-timing">
          With {key === 'gain' ? 'fader' : 'pan'} · {parameterLabel(p, current)}
        </small>
      )}
      {p.timing && (
        <small className="lane-timing">
          {differs && 'Current ' + parameterLabel(p, current) + ' · '}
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
      {printed ? (
        <>
          <small className="lane-timing">
            This track plays an Editor render. Switching to live MIDI keeps that edit available.
          </small>
          <button
            className="lane-primary"
            onClick={() => {
              const points = count ? data : [{ time: at, value: p.value }];
              change(t.id, { live: true, mix: withLane(t.mix, key, points) }, 'Use live MIDI · ' + p.label);
              reveal();
            }}
          >
            <Spline />
            Use live MIDI and {on ? 'show lane' : disabled ? 'resume' : 'automate'}
          </button>
          <button onClick={close}>
            <X />
            Keep Editor audio
          </button>
        </>
      ) : clearing ? (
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
