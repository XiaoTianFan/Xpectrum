import { memo, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import {
  ChevronDown,
  ChevronUp,
  GitMerge,
  Maximize2,
  Minimize2,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Plus,
  SlidersHorizontal,
} from 'lucide-react';
import { useAppStore } from '../../store';
import { parameterReset } from '../parameterReset';
import { canRoute } from '../../lib/console/graph';
import { change, finishChange, insertTrack, mix, setSession, useConsole } from '../../lib/console/session';
import {
  clamp,
  dB,
  editedSource,
  faderLabel,
  mutedDb,
  stripFor,
  type Strip,
  type Track,
} from '../../lib/console/model';
import { clearClips, levels, useTransport } from '../../lib/console/transport';
import { editOutput, popup, showSource } from '../../lib/console/actions';
import { adjust, inspect, useDesk } from './desk';
import { drag } from './Controls';
import { MuteSolo } from './Timeline';
import { Action } from './Toolbar';

const scale = [-90, -60, -42, -30, -24, -18, -12, -6, 0, 6, 12];
function height(db: number) {
  const first = scale.findIndex((n) => n >= db);
  if (first < 0) return 100;
  if (!first) return 0;
  return 10 * (first - 1 + (db - scale[first - 1]) / (scale[first] - scale[first - 1]));
}
function decibel(h: number) {
  const i = Math.min(9, Math.floor(h * 0.1));
  return Math.round(10 * (scale[i] + (h * 0.1 - i) * (scale[i + 1] - scale[i]))) / 10;
}

// There is one console clock. Coalesce its ticks into one paint for just
// the visible strips. After playback stops, only the decay needs frames.
type Paint = (now: number) => boolean;
const painters = new Map<Element, Paint>();
const visible = new Set<Paint>();
let observer: IntersectionObserver,
  unsubscribe: () => void,
  frame = 0;
function schedule() {
  if (frame || !visible.size) return;
  frame = requestAnimationFrame((now) => {
    frame = 0;
    let decay = false;
    for (const paint of visible) if (paint(now)) decay = true;
    if (decay) schedule();
  });
}
function watchMeter(el: Element, paint: Paint) {
  if (!painters.size) {
    observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        const draw = painters.get(entry.target);
        if (draw) {
          if (entry.isIntersecting) visible.add(draw);
          else visible.delete(draw);
        }
      }
      schedule();
    });
    unsubscribe = useTransport.subscribe(schedule);
  }
  painters.set(el, paint);
  observer.observe(el);
  return () => {
    observer.unobserve(el);
    painters.delete(el);
    visible.delete(paint);
    if (!painters.size) {
      observer.disconnect();
      unsubscribe();
      cancelAnimationFrame(frame);
      frame = 0;
    }
  };
}
function Meters({ id, name }: { id: string; name: string }) {
  const ref = useRef<HTMLButtonElement>(null);
  const recording = useTransport((s) => !!s.recording?.targets.some((t) => t.lane === id));
  useEffect(() => {
    const el = ref.current;
    const [left, right] = el.querySelectorAll('i');
    let last = 0,
      l = -1,
      r = -1,
      peak = -Infinity;
    return watchMeter(el, (now) => {
      const v = levels.get(id),
        dt = (now - last) * 0.001;
      last = now;
      const targetL = height(dB(v?.left ?? 0)),
        targetR = height(dB(v?.right ?? 0));
      const nextL = Math.max(targetL, l - 52 * dt);
      const nextR = Math.max(targetR, r - 52 * dt);
      if (nextL !== l) left.style.transform = 'scaleY(' + nextL / 100 + ')';
      if (nextR !== r) right.style.transform = 'scaleY(' + nextR / 100 + ')';
      if (!!v?.over !== (el.dataset.over === 'true')) el.dataset.over = String(!!v?.over);
      if (v && Math.max(v.left, v.right) > 0 && now - peak > 180) {
        el.title =
          (recording ? 'Input · ' : '') +
          'L ' +
          faderLabel(dB(v.left)) +
          ' · R ' +
          faderLabel(dB(v.right)) +
          ' dBFS · Click to clear clip indicator';
        peak = now;
      }
      l = nextL;
      r = nextR;
      return l > targetL || r > targetR;
    });
  }, [id, recording]);
  return (
    <button
      ref={ref}
      title="Clear clip indicator"
      className="strip-meters"
      aria-label={'Clear clipping · ' + name}
      onClick={() => {
        clearClips(id);
        schedule();
      }}
    >
      <span>
        <i />
      </span>
      <span>
        <i />
      </span>
    </button>
  );
}

const position = (pan: number) => (pan === 0 ? 'Center' : (pan < 0 ? 'L ' : 'R ') + Math.abs(pan));
function Pan({ t, strip }: { t: Track; strip: Strip }) {
  const [active, set] = useState(false);
  const update = (pan: number) => mix(t.id, { pan: clamp(Math.round(pan), -100, 100) }, 'pan' + t.id);
  return (
    <div className="pan-control">
      <span>L</span>
      <button
        className="pan-dial"
        role="slider"
        aria-label={'Pan ' + t.name}
        aria-valuemin={-100}
        aria-valuemax={100}
        aria-valuenow={strip.pan}
        aria-valuetext={position(strip.pan)}
        title={position(strip.pan) + ' · Drag to pan'}
        {...parameterReset(() => {
          update(0);
          finishChange();
        })}
        onKeyDown={(e) => {
          if (!['ArrowRight', 'ArrowUp', 'ArrowLeft', 'ArrowDown', 'Home', 'End'].includes(e.key)) return;
          e.preventDefault();
          update(
            e.key === 'Home'
              ? -100
              : e.key === 'End'
                ? 100
                : strip.pan + (e.key === 'ArrowUp' || e.key === 'ArrowRight' ? 1 : -1) * (e.shiftKey ? 10 : 1),
          );
        }}
        onKeyUp={finishChange}
        onBlur={finishChange}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          const { clientX: x, clientY: y } = e;
          set(true);
          drag(
            e,
            (event) => update(strip.pan + (event.clientX - x + y - event.clientY) * (event.shiftKey ? 0.2 : 1.4)),
            () => set(false),
          );
        }}
      >
        <i style={{ transform: 'rotate(' + strip.pan * 1.38 + 'deg)' }} />
      </button>
      <span>R</span>
      {(active || strip.pan !== 0) && <output>{position(strip.pan)}</output>}
    </div>
  );
}

function Fader({ t, strip }: { t: Track; strip: Strip }) {
  const [edit, setEdit] = useState(false);
  const label = faderLabel(strip.gain) + ' dB';
  function change(db: number) {
    mix(t.id, { gain: db }, 'gain' + t.id);
  }
  return (
    <>
      <div className="fader-area">
        <div className="fader-marks">
          {scale.map((n, i) => (
            <span key={n} style={{ bottom: i * 10 + '%' }}>
              {n === mutedDb ? '−∞' : n > 0 ? '+' + n : n}
            </span>
          ))}
        </div>
        <div className="volume-fader">
          <input
            type="range"
            aria-orientation="vertical"
            aria-label={'Fader ' + t.name}
            min={0}
            max={100}
            step={0.1}
            value={height(strip.gain)}
            title={label}
            aria-valuetext={label}
            {...parameterReset(() => {
              change(0);
              finishChange();
            })}
            onChange={(e) => change(decibel(+e.target.value))}
            onPointerUp={finishChange}
            onPointerCancel={finishChange}
            onKeyUp={finishChange}
            onBlur={finishChange}
          />
        </div>
        <Meters id={t.id} name={t.name} />
      </div>
      <div className="gain-readout">
        {edit ? (
          <input
            type="number"
            step={0.1}
            min={mutedDb}
            max={12}
            aria-label={'Set fader dB · ' + t.name}
            autoFocus
            defaultValue={strip.gain}
            onFocus={(e) => e.target.select()}
            onBlur={(e) => {
              if (e.target.value) {
                change(clamp(Math.round(+e.target.value * 10) / 10, mutedDb, 12));
                finishChange();
              }
              setEdit(false);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur();
              if (e.key === 'Escape') {
                e.currentTarget.value = '';
                e.currentTarget.blur();
              }
            }}
          />
        ) : (
          <button title="Set exact gain in decibels" onClick={() => setEdit(true)}>
            {label}
          </button>
        )}
      </div>
    </>
  );
}

// Options depend on the routing graph. Keep their input stable across
// slider gestures so they don't invalidate every other channel's controls.
function createRoutingSelector() {
  let routes: Track[] = [];
  return ({ project: { tracks } }: ReturnType<typeof useConsole.getState>) => {
    if (
      routes !== tracks &&
      (tracks.length !== routes.length ||
        tracks.some((t, i) => {
          const p = routes[i];
          return (
            t !== p &&
            (t.id !== p.id ||
              t.kind !== p.kind ||
              t.name !== p.name ||
              t.output !== p.output ||
              t.sends.length !== p.sends.length ||
              t.sends.some((s, j) => s.to !== p.sends[j].to))
          );
        }))
    )
      routes = tracks;
    return routes;
  };
}
function EditButton({ t, source, print, empty }: { t: Track; source?: number; print: boolean; empty: boolean }) {
  const busy = useAppStore((s) => s.isProcessing);
  return (
    <button
      className="edit-output"
      title={print ? 'Using edited audio · Open in Editor' : 'Open in Editor'}
      data-on={print}
      aria-label={'Edit ' + t.name + ' in Editor'}
      disabled={busy || (t.kind === 'audio' && source === undefined) || empty}
      onClick={() => (t.kind === 'audio' ? showSource(source) : editOutput(t.id))}
    >
      {print ? <GitMerge size={14} /> : <Pencil size={13} />}
    </button>
  );
}

const ChannelStrip = memo(function ChannelStrip({ t, tracks, source }: { t: Track; tracks: Track[]; source?: number }) {
  const focused = useConsole((s) => s.track === t.id);
  const lib = useConsole((s) => s.library);
  const strip = stripFor(t, lib);
  const print = editedSource(t, lib);
  const master = t.kind === 'master';
  const f = strip.fx;
  const hasFx =
    f.enabled && !!(f.bass || f.treble || f.mid || f.highpass || f.echo || f.room || f.ratio !== 1 || f.makeup);
  const assigned = strip.curves.gain.length + strip.curves.pan.length > 0;
  const input = useAppStore((s) => master && s.isProcessing);
  return (
    <section
      className={'channel-strip' + (master ? ' master-strip' : '') + (focused ? ' focused' : '')}
      aria-label={t.name + ' channel'}
      style={{ '--strip': t.color } as CSSProperties}
      onPointerDown={() => setSession({ track: t.id })}
    >
      <div className="strip-title">
        <button title={t.name + ' · Channel settings'} onClick={() => inspect(t.id)}>
          {t.name}
        </button>
        <button
          title="Insert effects"
          aria-label={'Inserts · ' + t.name}
          data-active={hasFx}
          onClick={() => inspect(t.id, 'Inserts')}
        >
          <SlidersHorizontal size={16} />
        </button>
      </div>
      <div className="strip-route">
        {print ? (
          <button
            className="print-source"
            onClick={() => inspect(t.id)}
            title="This edit replaces live inputs. Choose a signal source."
          >
            Edited
          </button>
        ) : (
          <span>Output</span>
        )}
        {master ? (
          <button onClick={() => popup('io')} disabled={input}>
            Audio I/O <ChevronDown size={12} />
          </button>
        ) : (
          <select
            aria-label={'Output · ' + t.name}
            value={t.output}
            onChange={(e) => change(t.id, { output: e.target.value }, 'Route ' + t.name)}
          >
            {tracks
              .filter(
                (target) =>
                  target.id === t.output ||
                  (target.kind !== 'audio' &&
                    !t.sends.some((s) => s.to === target.id) &&
                    canRoute(tracks, t.id, target.id)),
              )
              .map((target) => (
                <option key={target.id} value={target.id}>
                  {target.name}
                </option>
              ))}
          </select>
        )}
      </div>
      <div className="strip-actions">
        {master ? (
          <button onClick={() => inspect(t.id)}>
            <SlidersHorizontal size={13} />
            Master
          </button>
        ) : (
          <button aria-label={'Sends · ' + t.name} data-on={!!t.sends.length} onClick={() => inspect(t.id, 'Sends')}>
            {t.sends.length ? (
              <>
                {t.sends.length} send{t.sends.length === 1 ? '' : 's'}
              </>
            ) : (
              <>
                <Plus size={14} />
                Send
              </>
            )}
          </button>
        )}
        {assigned && (
          <button title="Automation" onClick={() => inspect(t.id, 'Automation')}>
            A
          </button>
        )}
        <EditButton t={t} source={source} print={!!print} empty={!lib.size} />
      </div>
      <Pan t={t} strip={strip} />
      <MuteSolo track={t} />
      <Fader t={t} strip={strip} />
    </section>
  );
});

export function MixerHeader({ short }: { short: boolean }) {
  const pane = useDesk((s) => s.pane);
  const dense = useDesk((s) => s.dense);
  const busy = useAppStore((s) => s.isProcessing);
  return (
    <div className="mixer-header">
      <button
        className="mixer-heading"
        onClick={() =>
          adjust({ pane: short ? (pane === 'mixer' ? 'both' : 'mixer') : pane === 'timeline' ? 'both' : 'timeline' })
        }
      >
        {(short ? pane !== 'mixer' : pane === 'timeline') ? <ChevronUp size={18} /> : <ChevronDown size={18} />}Mixer
      </button>
      <button className="desk-button" disabled={busy} onClick={() => insertTrack('bus')}>
        <Plus size={14} />
        Bus
      </button>
      <button className="desk-button" disabled={busy} onClick={() => insertTrack('aux')}>
        <Plus size={14} />
        Aux
      </button>
      <div />
      <Action
        small
        label="Compact mixer"
        active={dense}
        icon={dense ? PanelLeftOpen : PanelLeftClose}
        run={() => adjust({ dense: !dense })}
      />
      <Action
        small
        label={pane === 'mixer' ? 'Show timeline' : 'Expand mixer'}
        icon={pane === 'mixer' ? Minimize2 : Maximize2}
        run={() => adjust({ pane: pane === 'mixer' ? 'both' : 'mixer' })}
      />
    </div>
  );
}
export function Mixer() {
  const tracks = useConsole((s) => s.project.tracks);
  const [routing] = useState(createRoutingSelector);
  const routes = useConsole(routing);
  const clips = useConsole((s) => s.project.clips);
  const selected = useConsole((s) => s.selected[0]);
  // Find each strip's source once per clip change, outside fader gestures.
  const sources = useMemo(() => {
    const first = new Map<string, number>();
    let focused: (typeof clips)[number];
    for (const c of clips) {
      if (!first.has(c.track)) first.set(c.track, c.source);
      if (c.id === selected) focused = c;
    }
    return { first, focused };
  }, [clips, selected]);
  const dense = useDesk((s) => s.dense);
  const ref = useRef<HTMLDivElement>(null);
  const previous = useRef(tracks.length);
  useEffect(() => {
    if (previous.current < tracks.length) ref.current.scrollLeft = ref.current.scrollWidth;
    previous.current = tracks.length;
  }, [tracks.length]);
  return (
    <div ref={ref} className={'mixer-scroll' + (dense ? ' compact' : '')} aria-label="Mixer">
      {tracks.map((t) => (
        <ChannelStrip
          key={t.id}
          t={t}
          tracks={routes}
          source={sources.focused?.track === t.id ? sources.focused.source : (t.source ?? sources.first.get(t.id))}
        />
      ))}
    </div>
  );
}
