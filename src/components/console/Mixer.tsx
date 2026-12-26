import { AutomationModeControl } from './AutomationModeControl';
import { useTrim, useMonitor } from './liveControls';
import { orderKey, orderPointer } from './TrackLayout';
import { displayedTracks } from '../../lib/console/trackLayout';
import { memo, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Piano,
  KeyboardMusic,
  PanelsTopLeft,
  GitMerge,
  Layers,
  Maximize2,
  Minimize2,
  Pencil,
  Spline,
  SlidersHorizontal,
  SlidersVertical,
} from 'lucide-react';
import { useAppStore } from '../../store';
import { touchRange } from './Controls';
import { parameterReset } from '../parameterReset';
import { canRoute } from '../../lib/console/graph';
import { change, finishChange, setSession, useConsole } from '../../lib/console/session';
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
import { InsertSlots, SendStack } from './RackSlots';
import { InstrumentPanel } from './PianoRoll';
import { useMixerJump, useMixerScroll, useStripWindow } from './useMixerScroll';
import { schedule, watchMeter, useMixerTime } from './mixerClock';
import './mixer.css';
import { AddTracks } from './AddTracks';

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

const Meters = memo(function Meters({ id, name }: { id: string; name: string }) {
  const ref = useRef<HTMLButtonElement>(null);
  const recording = useTransport((s) => !!s.recording?.targets.some((t) => t.lane === id));
  useEffect(() => {
    const el = ref.current;
    const [left, right] = el.querySelectorAll('i');
    const readout = el.querySelector('output');
    let held = -Infinity,
      holdUntil = 0;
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
      if (el.dataset.reset) {
        held = -Infinity;
        readout.value = '−∞';
        delete el.dataset.reset;
      }
      const level = dB(Math.max(v?.left ?? 0, v?.right ?? 0));
      // Hold for a second, and leave the last peak readable after Stop.
      if (level > held || (now >= holdUntil && level > mutedDb)) {
        held = level;
        holdUntil = now + 1000;
        const value = faderLabel(level);
        if (readout.value !== value) readout.value = value;
      }
      if (v && Math.max(v.left, v.right) > 0 && now - peak > 180) {
        el.title =
          (recording ? 'Input · ' : '') +
          'L ' +
          faderLabel(dB(v.left)) +
          ' · R ' +
          faderLabel(dB(v.right)) +
          ' dBFS · Click to clear peak and clip indicator';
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
      title="Peak dBFS · Click to clear"
      className="strip-meters"
      aria-label={'Clear clipping · ' + name}
      onClick={() => {
        ref.current.dataset.reset = 'true';
        clearClips(id);
        schedule();
      }}
    >
      <output aria-label={'Peak dBFS · ' + name} aria-live="off">
        −∞
      </output>
      <span>
        <i />
      </span>
      <span>
        <i />
      </span>
    </button>
  );
});

const position = (pan: number) => (pan === 0 ? 'Center' : (pan < 0 ? 'L ' : 'R ') + Math.abs(pan));
type StripControl = { id: string; name: string; base: number; points: Strip['curves']['gain'] };
const Pan = memo(function Pan({ id, name, base, points }: StripControl) {
  const [active, set] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  const moving = !!points.length;
  const time = useMixerTime(points.length > 1, ref, 30);
  const { effective, value, update, rolling } = useTrim(id, 'pan', base, points, time);
  return (
    <div className="pan-control" data-lane-key="pan">
      <span>L</span>
      <button
        className="pan-dial"
        ref={ref}
        role="slider"
        aria-label={'Pan ' + name}
        aria-valuemin={-100}
        aria-valuemax={100}
        aria-valuenow={value}
        aria-valuetext={position(value)}
        title={
          position(value) +
          (rolling
            ? ' · Base ' + position(base)
            : moving
              ? ' · Automated ' + position(Math.round(effective))
              : ' · Drag to pan')
        }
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
                : value + (e.key === 'ArrowUp' || e.key === 'ArrowRight' ? 1 : -1) * (e.shiftKey ? 10 : 1),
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
            (event) => update(value + (event.clientX - x + y - event.clientY) * (event.shiftKey ? 0.2 : 1.4)),
            () => set(false),
          );
        }}
      >
        <i style={{ transform: 'rotate(' + value * 1.38 + 'deg)' }} />
        {moving && (
          <span
            className="moving-pan"
            aria-hidden="true"
            style={{ transform: 'rotate(' + effective * 1.38 + 'deg)' }}
          />
        )}
      </button>
      <span>R</span>
      {(active || value !== 0) && <output>{position(value)}</output>}
    </div>
  );
});

const Fader = memo(function Fader({ id, name, base, points }: StripControl) {
  const [edit, setEdit] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const moving = !!points.length;
  const time = useMixerTime(points.length > 1, ref, 30);
  const { effective, value, update: change, rolling } = useTrim(id, 'gain', base, points, time);
  const label = faderLabel(value) + ' dB';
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
        <div className="volume-fader" data-lane-key="gain" ref={ref}>
          {moving && <span className="moving-gain" aria-hidden="true" style={{ bottom: height(effective) + '%' }} />}
          <input
            type="range"
            aria-orientation="vertical"
            onPointerDown={(e) => touchRange(e, (v) => change(decibel(v)), true)}
            aria-label={'Fader ' + name}
            min={0}
            max={100}
            step={0.1}
            value={height(value)}
            title={
              rolling
                ? label + ' · Base ' + faderLabel(base) + ' dB'
                : moving
                  ? label + ' · Automated ' + faderLabel(effective) + ' dB'
                  : label
            }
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
        <Meters id={id} name={name} />
      </div>
      <div className="gain-readout" data-lane-key="gain">
        {edit ? (
          <input
            type="number"
            step={0.1}
            min={mutedDb}
            max={12}
            aria-label={'Set fader dB · ' + name}
            autoFocus
            defaultValue={value}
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
});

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

const ChannelStrip = memo(function ChannelStrip({
  t: sourceTrack,
  compact,
  tracks,
  source,
  visible,
}: {
  t: Track;
  compact: boolean;
  tracks: Track[];
  source?: number;
  visible: boolean;
}) {
  const t = useMonitor(sourceTrack);
  const focused = useConsole((s) => s.track === t.id);
  const [inside, setInside] = useState(false);
  const lib = useConsole((s) => s.library);
  const strip = stripFor(t, lib);
  const print = editedSource(t, lib);
  const master = t.kind === 'master';
  const assigned = Object.values(strip.curves).some((points) => points?.length);
  const empty = useConsole((s) => s.duration <= 0);
  const input = useAppStore((s) => master && s.isProcessing);
  return (
    <section
      className={'channel-strip' + (master ? ' master-strip' : '') + (focused ? ' focused' : '')}
      data-strip-id={t.id}
      data-lane-track={t.id}
      aria-label={t.name + ' channel'}
      onFocusCapture={() => setInside(true)}
      onBlurCapture={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setInside(false);
      }}
      style={{ '--strip': t.color } as CSSProperties}
      onPointerDown={(e) => {
        // A touch swipe across the rack should only scroll the viewport.
        if (!focused && (e.pointerType === 'mouse' || e.target.closest('input,select,[role=slider],[data-reorder]')))
          setSession({ track: t.id });
      }}
      onClick={() => {
        if (!focused) setSession({ track: t.id });
      }}
    >
      <div className="strip-title">
        <button
          data-reorder="track"
          aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight"
          title={t.name + ' · Channel settings · Drag to reorder or use Alt + ← / →'}
          onClick={() => inspect(t.id)}
          onPointerDown={(e) => orderPointer(e, t.id, t.name, 'mixer')}
          onKeyDown={(e) => orderKey(e, t.id, 'mixer')}
        >
          {t.name}
        </button>
        {compact && <AutomationModeControl id={t.id} name={t.name} />}
        <button title="Channel settings" aria-label={'Channel settings · ' + t.name} onClick={() => inspect(t.id)}>
          <SlidersHorizontal size={16} />
        </button>
      </div>
      {(visible || master || focused || inside) && (
        <>
          <div className="strip-patch">
            {t.kind === 'instrument' ? (
              <InstrumentPanel track={t} />
            ) : (
              <button onClick={() => inspect(t.id)}>
                {t.channels === 1 ? 'Mono' : 'Stereo'} ·{' '}
                {t.kind === 'audio' ? 'Audio' : t.kind === 'bus' ? 'Bus' : t.kind === 'aux' ? 'Aux' : 'Main'}
              </button>
            )}
          </div>
          <InsertSlots t={t} strip={strip} />
          <SendStack t={t} tracks={tracks} strip={strip} />
          <div className="strip-route">
            {print ? (
              <button
                className="print-source"
                onClick={() => inspect(t.id)}
                title="This edit replaces live inputs. Choose a signal source."
              >
                {t.warp && !t.instrument ? 'Stretched' : 'Edited'}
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
          {!compact && <AutomationModeControl id={t.id} name={t.name} />}
          <div className="strip-actions">
            <MuteSolo track={t} />
            <button
              title="Automation points"
              aria-label={'Automation points · ' + t.name}
              data-on={assigned}
              onClick={() => inspect(t.id, 'Automation')}
            >
              <Spline size={14} />
            </button>
            <EditButton t={t} source={source} print={!!print} empty={empty} />
          </div>
          <Pan id={t.id} name={t.name} base={strip.pan} points={strip.curves.pan} />
          <Fader id={t.id} name={t.name} base={strip.gain} points={strip.curves.gain} />
        </>
      )}
    </section>
  );
});

const panelViews = [
  ['mixer', 'Mixer', SlidersVertical],
  ['piano', 'Piano roll', Piano],
  ['inserts', 'Inserts', PanelsTopLeft],
] as const;

// The picker lists channel labels in display order. A new automation
// point, note or fader value cannot change its options.
function channelLabels() {
  let items: Pick<Track, 'id' | 'name' | 'color' | 'kind'>[] = [];
  return (s: ReturnType<typeof useConsole.getState>) => {
    const tracks = displayedTracks(s.project);
    if (
      tracks.length !== items.length ||
      tracks.some(({ id, name, color, kind }, i) => {
        const t = items[i];
        return id !== t.id || name !== t.name || color !== t.color || kind !== t.kind;
      })
    )
      items = tracks.map(({ id, name, color, kind }) => ({ id, name, color, kind }));
    return items;
  };
}
export function MixerHeader({
  short,
  selected,
  instrument,
}: {
  short: boolean;
  selected?: string;
  instrument: boolean;
}) {
  const pane = useDesk((s) => s.pane);
  const bottom = useDesk((s) => s.bottom);
  const [labels] = useState(channelLabels);
  const tracks = useConsole((s) => (bottom === 'mixer' ? undefined : labels(s)));
  const track = tracks?.find((t) => t.id === selected);
  const { show, toTop, jump } = useMixerJump();
  const destination = toTop ? 'Inserts' : 'Faders';
  const visible = short ? pane === 'mixer' : pane !== 'timeline';
  const keys = useDesk((s) => s.keys);
  const label = panelViews.find(([id]) => id === bottom)[1].toLowerCase();
  const locked = useTransport((s) => s.midi);
  return (
    <div className="mixer-header panel-views" data-view={bottom}>
      {panelViews.map(([id, title, Icon]) => {
        const active = bottom === id && visible;
        return (
          <button
            key={id}
            className="desk-button panel-switch"
            data-on={active}
            aria-pressed={active}
            aria-label={title}
            onClick={() =>
              adjust({
                bottom: id,
                pane: active ? (short ? 'both' : 'timeline') : short || pane === 'mixer' ? 'mixer' : 'both',
              })
            }
            title={(active ? 'Hide ' : 'Show ') + title.toLowerCase()}
          >
            {active ? <ChevronDown size={16} /> : bottom === id ? <ChevronUp size={16} /> : <Icon size={15} />}
            <span>{title}</span>
          </button>
        );
      })}
      {instrument && (
        <button
          type="button"
          className="desk-button panel-switch panel-keys"
          aria-label="Show playable keys"
          title={keys && visible ? 'Hide playable keyboard' : 'Show playable keyboard'}
          data-on={keys && visible}
          aria-pressed={keys && visible}
          onClick={() => adjust(visible ? { keys: !keys } : { keys: true, pane: short ? 'mixer' : 'both' })}
        >
          <KeyboardMusic size={16} />
          <span>Keys</span>
        </button>
      )}
      {bottom === 'mixer' && <AddTracks mixer />}
      {bottom !== 'mixer' && track && (
        <select
          className="panel-track"
          aria-label={bottom === 'inserts' ? 'Insert channel' : 'Piano roll instrument'}
          value={track.id}
          style={{ color: track.color }}
          disabled={locked}
          title={track.name}
          onChange={(event) => {
            const id = event.target.value;
            setSession({ track: id, selected: [], pointSelection: undefined });
            adjust({ reveal: id });
          }}
        >
          {tracks.map(
            (t) =>
              (bottom === 'inserts' || t.kind === 'instrument') && (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ),
          )}
        </select>
      )}
      {bottom !== 'mixer' && track && <AutomationModeControl id={track.id} name={track.name} />}
      <div />
      {show && bottom === 'mixer' && (
        <button
          className="desk-button mixer-jump"
          onClick={jump}
          title={'Jump to ' + destination.toLowerCase()}
          aria-label={'Jump to ' + destination.toLowerCase()}
        >
          {toTop ? <Layers size={15} /> : <SlidersVertical size={15} />}
          <span>{toTop ? 'Top' : destination}</span>
        </button>
      )}
      <Action
        small
        label={pane === 'mixer' ? 'Show timeline' : 'Expand ' + label}
        icon={pane === 'mixer' ? Minimize2 : Maximize2}
        run={() => adjust({ pane: pane === 'mixer' ? 'both' : 'mixer' })}
      />
    </div>
  );
}
export function Mixer() {
  const tracks = useConsole((s) => displayedTracks(s.project));
  const [routing] = useState(createRoutingSelector);
  const routes = useConsole<Track[]>(routing);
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
  const ref = useRef<HTMLDivElement>(null);
  const compact = useMixerScroll(ref);
  const visible = useStripWindow(ref, tracks.length);
  const rows = routes.reduce((max, t) => Math.max(max, t.sends.length), 0);
  const instruments = routes.some((t) => t.kind === 'instrument');
  return (
    <div
      ref={ref}
      className="mixer-scroll studio-rack"
      data-instruments={instruments}
      data-compact={compact}
      aria-label="Mixer"
      role="region"
      tabIndex={0}
      style={{ '--send-rows': rows } as CSSProperties}
    >
      {tracks.map((t, index) => (
        <ChannelStrip
          compact={compact}
          visible={index >= visible.first && index < visible.end}
          key={t.id}
          t={t}
          tracks={routes}
          source={sources.focused?.track === t.id ? sources.focused.source : (t.source ?? sources.first.get(t.id))}
        />
      ))}
    </div>
  );
}
