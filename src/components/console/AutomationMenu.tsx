import { pulse } from '../../lib/console/tempo';
import { AutomationModeControl } from './AutomationModeControl';
import { bindControlGestures, usePendingLane } from './liveControls';
import { useLayoutEffect, useState } from 'react';
import { Check, CirclePlus, Eye, Pause, Pencil, Play, Spline, Trash2, X } from 'lucide-react';
import {
  automationParameters,
  curveValue,
  parameterLabel,
  readingAt,
  withLane,
  type AutomationParameter,
} from '../../lib/console/automation';
import { clamp, maxTime, stripFor, timecode, withPoint } from '../../lib/console/model';
import { change, finishChange, session, useConsole } from '../../lib/console/session';
import { transport } from '../../lib/console/transport';
import { firstPoint } from '../../lib/console/pointOps';
import { Popover } from './Controls';
import { adjust, automate, needsLive, useDesk } from './desk';
import { writePoints } from './automationEdit';
import { laneGestures, type Target } from './laneGesture';
import './automationMenu.css';

type Request = Target & { at: number };

export function AutomationMenu() {
  useLayoutEffect(bindControlGestures, []);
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
  const [editing, edit] = useState(false);
  const t = useConsole((s) => s.project.tracks.find((track) => track.id === id));
  const lib = useConsole((s) => s.library);
  const pending = usePendingLane(id, key);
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
  const { current, lane } = readingAt(t, strip, p, pulse(session().project), at);
  const value = disabled ? curveValue(p, data, at) : lane;
  const differs = on && parameterLabel(p, value) !== parameterLabel(p, current);
  const trim = key === 'gain' || key === 'pan';
  const reveal = () => {
    close();
    const dialog = owner.closest('dialog');
    if (dialog?.open) dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
    automate(id, key);
  };
  const index = firstPoint(data, at - 1e-6);
  const existing = data[index]?.time <= at + 1e-6;
  const canWrite = !pending && !disabled && !printed && (existing || count < 50000);
  const put = (v: number) => {
    if (!canWrite) return;
    const time = existing ? data[index].time : at;
    if (!existing || data[index].value !== v)
      writePoints(id, key, withPoint(data, { time, value: v }, existing ? index : -1));
    close();
  };
  const label = (trim ? 'Trim ' : differs ? 'Lane ' : '') + parameterLabel(p, value);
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
                edit(false);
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
      <div className="lane-mode">
        <span>Track automation</span>
        <AutomationModeControl id={id} name={t.name} onChoose={close} />
      </div>
      <div className="lane-status" data-on={on}>
        {canWrite && !clearing && !editing ? (
          <button
            className="lane-value"
            aria-label="Edit point value"
            title="Set a value at the captured playhead time"
            onClick={() => edit(true)}
          >
            {label}
            <Pencil />
          </button>
        ) : (
          <span>{label}</span>
        )}
        <span>{count ? (disabled ? 'Off · ' : '') + count + (count === 1 ? ' point' : ' points') : 'Manual'}</span>
      </div>
      {trim && (
        <small className="lane-timing">
          With {key === 'gain' ? 'fader' : 'pan'} · {parameterLabel(p, current)}
        </small>
      )}
      {(key === 'synth.bendOffset' || key === 'synth.modOffset') && (
        <small className="lane-timing">
          Adds to live and recorded {key === 'synth.bendOffset' ? 'pitch bend (±2 st)' : 'modulation (CC1, 0–127)'}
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
      {pending ? (
        <>
          <small className="lane-timing">Pause playback to edit the recorded points.</small>
          <button onClick={reveal}>Show curve</button>
        </>
      ) : editing && canWrite ? (
        <PointEntry
          parameter={p}
          at={at}
          initial={existing ? data[index].value : value}
          save={put}
          cancel={() => edit(false)}
        />
      ) : printed ? (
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
            <button
              aria-label="Point at playhead"
              disabled={!canWrite}
              onClick={() => (existing ? close() : put(value))}
            >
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

// Write only on confirmation. The transport can keep playing while the
// user types, but the point belongs to the instant the menu was invoked.
function PointEntry({
  parameter: p,
  at,
  initial,
  save,
  cancel,
}: {
  parameter: AutomationParameter;
  at: number;
  initial: number;
  save(value: number): void;
  cancel(): void;
}) {
  const options = p.choices ?? (p.toggle ? ['Off', 'On'] : undefined);
  const title = p.key === 'gain' || p.key === 'pan' ? 'Trim' : 'Value';
  return (
    <form
      className="lane-entry"
      onSubmit={(e) => {
        e.preventDefault();
        const raw = new FormData(e.currentTarget).get('value');
        const n = Number(raw);
        if (
          raw !== '' &&
          raw !== null &&
          Number.isFinite(n) &&
          n >= p.min &&
          n <= p.max &&
          (!(options || p.discrete) || Number.isInteger(n))
        )
          save(n);
      }}
    >
      <label>
        <span>
          {title} at {timecode(at, true)} {p.unit && ' · ' + p.unit}
        </span>
        {options ? (
          <select name="value" aria-label="Automation point value" defaultValue={initial} autoFocus>
            {options.map((option, i) => (
              <option key={i} value={i}>
                {option}
              </option>
            ))}
          </select>
        ) : (
          <input
            name="value"
            aria-label="Automation point value"
            type="number"
            defaultValue={initial}
            min={p.min}
            max={p.max}
            step={p.discrete ? 1 : 'any'}
            required
            autoFocus
            onFocus={(e) => e.currentTarget.select()}
          />
        )}
      </label>
      <div>
        <button type="button" onClick={cancel}>
          Cancel
        </button>
        <button type="submit" className="lane-primary">
          <Check />
          Set point
        </button>
      </div>
    </form>
  );
}
