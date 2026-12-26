import { ride, useRide } from './liveControls';
import { updateInsert } from './insertControls';
import { memo, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AudioLines, GripVertical, Power } from 'lucide-react';
import { coefficients, eqMaxHz, magnitude } from '../../lib/processors/eq';
import { clamp, dB, faderLabel, mutedDb, type Track, type Strip } from '../../lib/console/model';
import { mix, commit, change, finishChange } from '../../lib/console/session';
import { mixRate, useTransport } from '../../lib/console/transport';
import {
  applied,
  eqFor,
  insertNames,
  insertOn,
  moveInsert,
  type ResolvedInsert,
  type InsertId,
} from '../../lib/console/rack';
import { touchRange } from './Controls';
import { parameterReset } from '../parameterReset';
import { drag } from './Controls';
import { appendSend, canAddAux, canAddSend, sendTargets, sendAt } from '../../lib/console/rackSends';
import { useInsertValues, useSendTime } from './mixerClock';
import { automate, inspect } from './desk';

const MiniEQ = memo(function MiniEQ({ id, name, fx }: { id: string; name: string; fx: ResolvedInsert }) {
  const rate = useTransport((s) => s.rate) || mixRate();
  const response = useMemo(() => {
    const filters = coefficients(eqFor(fx), rate);
    if (!filters.length) return 'M0 18 H120';
    const maxHz = Math.min(20000, eqMaxHz(rate));
    let path = '';
    for (let x = 0; x <= 120; x++) {
      const hz = 20 * (maxHz / 20) ** (x / 120);
      const y = 18 - clamp(dB(magnitude(filters, hz, rate)), -18, 18);
      path += (x ? ' L' : 'M') + x + ' ' + y.toFixed(2);
    }
    return path;
  }, [fx, rate]);
  return (
    <button
      className="strip-eq"
      data-lane-key="fx.eqAmount"
      aria-label={'Inserts · ' + name}
      title={'Edit equalizer · ' + name}
      data-bypass={!fx.enabled || !insertOn(fx, 'eq')}
      onClick={() => inspect(id, 'Inserts', 'eq')}
    >
      <svg aria-hidden="true" viewBox="0 0 120 36" preserveAspectRatio="none">
        <path className="strip-grid" d="M0 9H120M0 18H120M0 27H120 M28 0V36 M68 0V36 M108 0V36" />
        <path d={response + ' L120 18 H0 Z'} fill="currentColor" opacity=".13" />
        <path d={response} fill="none" stroke="currentColor" strokeWidth="1.7" vectorEffect="non-scaling-stroke" />
      </svg>
      <span>EQ</span>
    </button>
  );
});

// Rebuilding an EQ response and its controls on an unrelated automation
// drag can dominate the render. Compare both directions for deleted lanes
// as well as added ones. Lane arrays are immutable between revisions.
function sameLanes(a: Strip, b: Strip, prefix: string) {
  if (a.curves === b.curves) return true;
  for (const key in a.curves) if (key.startsWith(prefix) && a.curves[key] !== b.curves[key]) return false;
  for (const key in b.curves) if (key.startsWith(prefix) && a.curves[key] !== b.curves[key]) return false;
  return true;
}
function InsertSlotsContent({ t, strip }: { t: Pick<Track, 'id' | 'name'>; strip: Strip }) {
  const ref = useRef<HTMLDivElement>(null);
  const fx = useInsertValues(strip, ref);
  const writing = useRide(t.id);
  const [arrange, setArrange] = useState<{ from: InsertId; to: number }>();
  const order = fx.order;
  const commit = (id: InsertId, to: number) => {
    const next = moveInsert(strip.fx, id, to);
    if (next !== strip.fx) mix(t.id, { fx: next });
  };
  return (
    <>
      <MiniEQ id={t.id} name={t.name} fx={fx} />
      <div ref={ref} className="insert-slots" aria-label={'Insert order · ' + t.name}>
        {order.map((id, index) => {
          const name = insertNames[id];
          const on = insertOn(fx, id);
          const enabled = on && fx.enabled;
          const drop = arrange?.to === index && arrange.from !== id;
          return (
            <div
              key={id}
              className="insert-slot"
              data-applied={applied(fx, id)}
              data-bypass={!enabled}
              data-moving={arrange?.from === id}
              data-land={drop ? (index > order.indexOf(arrange.from) ? 'after' : 'before') : undefined}
            >
              <button
                className="slot-switch"
                data-lane-key={'fx.' + id + 'On'}
                aria-pressed={on}
                disabled={!writing && !!strip.curves['fx.' + id + 'On']?.length}
                title={(on ? 'Bypass ' : 'Enable ') + name}
                aria-label={'Enable ' + name + ' · ' + t.name}
                onClick={() => updateInsert(t.id, { [id + 'On']: !on })}
              >
                <Power size={13} />
              </button>
              <button
                className="slot-open"
                aria-label={name + ' · ' + t.name}
                title={'Edit ' + name + ' · Slot ' + (index + 1)}
                onClick={() => inspect(t.id, 'Inserts', id)}
              >
                {name}
              </button>
              <button
                className="slot-grip"
                data-reorder=""
                title="Drag to reorder or use the up and down arrows"
                aria-label={'Move ' + name + ' · ' + t.name + ' · Position ' + (index + 1)}
                onKeyDown={(e) => {
                  if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
                  e.preventDefault();
                  commit(id, index + (e.key === 'ArrowUp' ? -1 : 1));
                }}
                onPointerDown={(e) => {
                  if (e.button !== 0 || !e.isPrimary) return;
                  const box = e.currentTarget.parentElement.getBoundingClientRect();
                  let to = index;
                  setArrange({ from: id, to });
                  drag(
                    e,
                    (event) => {
                      const next = clamp(
                        index + Math.floor((event.clientY - box.top) / box.height),
                        0,
                        order.length - 1,
                      );
                      if (next !== to) setArrange({ from: id, to: (to = next) });
                    },
                    (event) => {
                      setArrange(undefined);
                      if (event.type === 'pointerup') commit(id, to);
                    },
                  );
                }}
              >
                <GripVertical size={14} />
              </button>
            </div>
          );
        })}
      </div>
    </>
  );
}
export const InsertSlots = memo(
  InsertSlotsContent,
  (a, b) =>
    a.t.id === b.t.id && a.t.name === b.t.name && a.strip.fx === b.strip.fx && sameLanes(a.strip, b.strip, 'fx.'),
);

export function AddSend({ t, tracks, named = false }: { t: Track; tracks: Track[]; named?: boolean }) {
  const choices = useMemo(() => sendTargets(tracks, t.id), [tracks, t.id]);
  return (
    <select
      aria-label={'Add send · ' + t.name}
      title="Add a send"
      value=""
      disabled={!canAddSend(t) || (!canAddAux(tracks) && !choices.length)}
      onChange={(e) => {
        const id = e.target.value;
        commit('Add send', (p) => appendSend(p, t.id, id === 'new' ? undefined : id));
      }}
    >
      <option disabled value="">
        {named ? 'Add send' : '+'}
      </option>
      {canAddAux(tracks) && <option value="new">Send to new aux</option>}
      {choices.map((d) => (
        <option key={d.id} value={d.id}>
          {d.name}
        </option>
      ))}
    </select>
  );
}

function SendStackContent({
  t,
  tracks,
  strip,
  rowsOnly = false,
}: {
  t: Track;
  tracks: Track[];
  strip: Strip;
  rowsOnly?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const previous = useRef(t.sends.length);
  useLayoutEffect(() => {
    if (rowsOnly && t.sends.length > previous.current) ref.current.scrollTop = ref.current.scrollHeight;
    previous.current = t.sends.length;
  }, [rowsOnly, t.sends.length]);
  const time = useSendTime(strip, ref);
  const writing = useRide(t.id);
  const show = () => inspect(t.id, 'Sends');
  return (
    <div className="strip-sends" ref={ref}>
      {rowsOnly ? null : t.kind === 'master' ? (
        <button className="send-stack-head" onClick={() => inspect(t.id)}>
          <AudioLines size={13} />
          Master
        </button>
      ) : (
        <div className="send-stack-head">
          <button aria-label={'Sends · ' + t.name} title="Manage sends" onClick={show}>
            Sends
          </button>
          <AddSend t={t} tracks={tracks} />
        </div>
      )}
      {t.sends.map((s, i) => {
        const target = tracks.find((track) => track.id === s.to);
        if (!target) return null;
        const { gain, pre, levelLane, stageLane } = sendAt(s, strip, time);
        const set = (gain: number) =>
          ride(t.id, { ['send.' + s.to + '.gain']: gain }) ||
          change(
            t.id,
            { sends: t.sends.map((send) => (send === s ? { ...s, gain } : send)) },
            'Adjust send',
            'send' + t.id + s.to,
          );
        return (
          <div key={s.to} className="strip-send">
            <div>
              <button className="send-name" title={'Edit send to ' + target.name} onClick={show}>
                {target.name}
              </button>
              <button
                className="send-stage"
                data-lane-key={'send.' + s.to + '.pre'}
                aria-label={'Pre-fader send ' + (i + 1) + ' · ' + t.name}
                aria-pressed={pre}
                data-lane={!!stageLane}
                title={
                  !writing && stageLane
                    ? 'Edit send position automation'
                    : pre
                      ? 'Pre-fader · Switch to post-fader'
                      : 'Post-fader · Switch to pre-fader'
                }
                onClick={() =>
                  !writing && stageLane
                    ? automate(t.id, stageLane)
                    : ride(t.id, { ['send.' + s.to + '.pre']: +!pre }) ||
                      change(
                        t.id,
                        { sends: t.sends.map((send) => (send === s ? { ...s, pre: !s.pre } : send)) },
                        'Send position',
                      )
                }
              >
                {pre ? 'Pre' : 'Post'}
              </button>
            </div>
            <div data-lane-key={'send.' + s.to + '.gain'}>
              <input
                type="range"
                onPointerDown={(e) => touchRange(e, set)}
                min={mutedDb}
                max={12}
                step={0.1}
                value={gain}
                disabled={!writing && !!levelLane}
                aria-label={'Send to ' + target.name + ' · ' + t.name}
                aria-valuetext={faderLabel(gain) + ' dB'}
                {...parameterReset(() => {
                  set(-12);
                  finishChange();
                }, !writing && !!levelLane)}
                onChange={(e) => set(e.target.valueAsNumber)}
                onPointerUp={finishChange}
                onPointerCancel={finishChange}
                onBlur={finishChange}
                onKeyUp={finishChange}
              />
              <button
                className="send-value"
                data-lane={!!levelLane}
                title={levelLane ? 'Edit send level automation' : 'Edit level in dB'}
                onClick={() => (levelLane ? automate(t.id, levelLane) : show())}
              >
                {faderLabel(gain)}
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
export const SendStack = memo(
  SendStackContent,
  (a, b) =>
    a.rowsOnly === b.rowsOnly &&
    a.tracks === b.tracks &&
    a.t.id === b.t.id &&
    a.t.kind === b.t.kind &&
    a.t.name === b.t.name &&
    a.t.sends === b.t.sends &&
    sameLanes(a.strip, b.strip, 'send.'),
);
