import { useRide } from './liveControls';
import { memo, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight, GripVertical, Power, RotateCcw, Spline } from 'lucide-react';
import { eqMaxHz, hasGain, shapes, type Shape } from '../../lib/processors/eq';
import { stripFor, type Strip, type Track } from '../../lib/console/model';
import {
  bandFor,
  bandKeys,
  fxRange,
  insertGroups,
  insertNames,
  insertOn,
  moveInsert,
  toneKeys,
  toneShapes,
  type BandKey,
  type FxKey,
  type InsertId,
  type ResolvedInsert,
} from '../../lib/console/rack';
import { useConsole } from '../../lib/console/session';
import { useTransport, mixRate } from '../../lib/console/transport';
import { Popover } from './Controls';
import { DeviceCard, DeviceControls, DeviceKnob } from './DeviceControls';
import { DeviceOutput } from './DeviceOutput';
import { DevicePlot } from './DevicePlot';
import { automate, inspect } from './desk';
import { bands, resetInsert, settings, updateInsert, useEQBand } from './insertControls';
import { useInsertValues } from './mixerClock';
import { dragDevice, focusMovedDevice, moveDeviceKey, navigateDevices, useDeviceScroll } from './useDeviceScroll';
import './deviceLane.css';

type InsertProps = {
  key?: string;
  track: string;
  strip: Strip;
  fx: ResolvedInsert;
  id: InsertId;
  index: number;
  rate: number;
};

function Handle({ track, strip, fx, id, index }: InsertProps) {
  const [anchor, menu] = useState<DOMRect>();
  const grip = useRef<HTMLButtonElement>(null);
  const writing = useRide(track);
  const name = insertNames[id];
  const count = fx.order.length;
  const move = (to: number) => {
    menu(undefined);
    const next = moveInsert(strip.fx, id, to);
    if (next !== strip.fx) {
      updateInsert(track, { order: next.order });
      focusMovedDevice(grip.current);
    }
  };
  return (
    <>
      <button
        ref={grip}
        type="button"
        className="device-grip"
        title="Drag or use ← / → to reorder · Click for options"
        aria-label={'Move ' + name + ' · Position ' + (index + 1) + ' of ' + count}
        aria-haspopup="dialog"
        aria-expanded={!!anchor}
        aria-keyshortcuts="ArrowLeft ArrowRight Home End"
        onPointerDown={(e) => dragDevice(e, index, move)}
        onKeyDown={(e) => moveDeviceKey(e, index, count, move)}
        onClick={(e) => menu(e.currentTarget.getBoundingClientRect())}
      >
        <GripVertical size={16} />
      </button>
      {anchor && (
        <Popover title={name + ' options'} anchor={anchor} close={() => menu(undefined)}>
          <button type="button" disabled={!index} onClick={() => move(index - 1)}>
            <ArrowLeft />
            Move earlier
          </button>
          <button type="button" disabled={index === count - 1} onClick={() => move(index + 1)}>
            <ArrowRight />
            Move later
          </button>
          <hr />
          <button
            type="button"
            onClick={() => {
              menu(undefined);
              automate(track, 'fx.' + id + 'On');
            }}
          >
            <Spline />
            Automate bypass
          </button>
          <button
            type="button"
            disabled={!writing && !!strip.curves['fx.enabled']?.length}
            onClick={() => {
              menu(undefined);
              updateInsert(track, { enabled: !fx.enabled });
            }}
          >
            <Power />
            {fx.enabled ? 'Bypass all inserts' : 'Restore insert chain'}
          </button>
          <button
            type="button"
            onClick={() => {
              menu(undefined);
              resetInsert(track, id);
            }}
          >
            <RotateCcw />
            Reset {name}
          </button>
        </Popover>
      )}
    </>
  );
}

function Presets({ track, fx, id }: { track: string; fx: ResolvedInsert; id: Exclude<InsertId, 'eq'> }) {
  const presets = settings[id];
  const selected = presets.find((p) => Object.entries(p.patch).every(([key, v]) => fx[key] === v));
  return (
    <select
      aria-label={insertNames[id] + ' preset'}
      title="Apply preset"
      value={selected?.name ?? ''}
      onChange={(e) => {
        const preset = presets.find((p) => p.name === e.target.value);
        if (preset) updateInsert(track, { ...preset.patch, [id + 'On']: true });
      }}
    >
      <option value="" disabled>
        Preset
      </option>
      {presets.map((p) => (
        <option key={p.name}>{p.name}</option>
      ))}
    </select>
  );
}

function AudioDevice(props: InsertProps) {
  const { track, fx, strip, id, rate } = props;
  const name = insertNames[id];
  const power = `${id}On` as const;
  const enabled = insertOn(fx, id);
  const writing = useRide(track);
  const automated = (key: string) => !writing && !!strip.curves['fx.' + key]?.length;
  const [band, select] = useEQBand(id === 'eq' ? track : '', 'mid');
  const selected = bandFor(fx, band);
  const cut = band === 'highpass' || band === 'lowpass';
  const open = () => {
    if (id === 'eq') select(band);
    inspect(track, 'Inserts', id);
  };
  function knob(key: FxKey, label?: string) {
    const config = fxRange(key);
    const value = Number(fx[key]);
    const hz = config.unit === 'Hz';
    const caption = config.label.startsWith(name + ' ') ? config.label : name + ' ' + config.label.toLowerCase();
    return (
      <DeviceKnob
        key={key}
        name={caption}
        lane={'fx.' + key}
        label={label ?? config.label}
        min={config.min}
        max={hz ? Math.min(config.max, eqMaxHz(rate)) : config.max}
        step={config.step}
        unit={config.unit}
        value={value}
        log={config.log || key === 'highpass'}
        neutral={config.initial}
        display={hz && !value ? 'Off' : undefined}
        automated={automated(key)}
        update={(v) => updateInsert(track, { [key]: v }, key)}
        automate={() => automate(track, 'fx.' + key)}
      />
    );
  }
  const controls = (more: boolean) => {
    switch (id) {
      case 'eq':
        if (!more)
          return (
            <>
              {knob(cut ? band : (`${band}Hz` as const), 'Frequency')}
              {hasGain(selected.type) ? knob(band, 'Gain') : knob('eqAmount')}
              {knob(`${band}Q` as const, 'Q')}
            </>
          );
        return (
          <>
            <div className="device-filter">
              <button
                type="button"
                aria-label={'Enable ' + bands[band]}
                aria-pressed={selected.enabled}
                data-lane-key={'fx.' + (cut ? band : band + 'On')}
                disabled={automated(cut ? band : band + 'On')}
                onClick={() =>
                  updateInsert(
                    track,
                    cut ? { [band]: selected.enabled ? 0 : selected.hz } : { [band + 'On']: !selected.enabled },
                  )
                }
              >
                <Power size={13} /> {bands[band]}
              </button>
              {!cut && (
                <select
                  aria-label={bands[band] + ' shape'}
                  value={selected.type}
                  data-lane-key={'fx.' + band + 'Shape'}
                  disabled={automated(band + 'Shape')}
                  onChange={(e) => updateInsert(track, { [band + 'Shape']: e.target.value as Shape })}
                >
                  {toneShapes.map((type) => (
                    <option key={type} value={type}>
                      {shapes[type]}
                    </option>
                  ))}
                </select>
              )}
            </div>
            {hasGain(selected.type) && knob('eqAmount')}
          </>
        );
      case 'compressor':
        return more ? (
          <>
            {knob('attack')}
            {knob('release')}
            {knob('blend')}
          </>
        ) : (
          <>
            {knob('threshold')}
            {knob('ratio')}
            {knob('makeup')}
          </>
        );
      case 'echo':
        return more ? (
          <>
            {knob('pingPong')}
            {knob('echoTone')}
          </>
        ) : (
          <>
            {knob('delayMs', 'Time')}
            {knob('feedback')}
            {knob('echo', 'Mix')}
          </>
        );
      case 'resonator':
        return more ? (
          <>
            {knob('dispersion')}
            {knob('absorption')}
            {knob('splitCents', 'Split')}
          </>
        ) : (
          <>
            {knob('tuneHz')}
            {knob('ringTime')}
            {knob('resonance', 'Mix')}
          </>
        );
      case 'reverb':
        return more ? (
          <>
            {knob('damping')}
            {knob('roomWidth')}
          </>
        ) : (
          <>
            {knob('decay')}
            {knob('predelay')}
            {knob('room', 'Mix')}
          </>
        );
    }
  };
  return (
    <DeviceCard
      deviceId={id}
      width={240}
      title={name}
      className={'chain-insert chain-' + id}
      open={open}
      description={'Open ' + name + ' editor'}
      enabled={enabled}
      powerLane={'fx.' + power}
      toggle={automated(power) ? undefined : () => updateInsert(track, { [power]: !enabled })}
      actions={
        <>
          {id === 'eq' ? (
            <select
              aria-label="Equalizer band"
              title={'Edit ' + bands[band] + ' · ' + shapes[selected.type]}
              value={band}
              onChange={(e) => select(e.target.value as BandKey)}
            >
              {bandKeys.map((key) => (
                <option key={key} value={key}>
                  {bands[key]}
                </option>
              ))}
            </select>
          ) : (
            <Presets track={track} fx={fx} id={id} />
          )}
          <Handle {...props} />
        </>
      }
    >
      <DevicePlot id={id} fx={fx} band={band} rate={rate} open={open} name={name} />
      <DeviceControls>{controls(false)}</DeviceControls>
      <div className="device-more">
        <DeviceControls columns={id === 'compressor' ? 3 : 2}>{controls(true)}</DeviceControls>
      </div>
    </DeviceCard>
  );
}

// One automation clock drives the row. A moving threshold should redraw
// just the compressor, leaving even the offscreen EQ plots untouched.
const slotKeys = Object.fromEntries(Object.entries(insertGroups).map(([id, fields]) => [id, Object.keys(fields)]));
slotKeys.eq.push(...toneKeys.map((k) => k + 'Shape'));
const Slot = memo(
  AudioDevice,
  (a: InsertProps, b: InsertProps) =>
    a.track === b.track &&
    a.id === b.id &&
    a.index === b.index &&
    a.rate === b.rate &&
    a.strip.curves === b.strip.curves &&
    a.fx.order === b.fx.order &&
    a.fx.enabled === b.fx.enabled &&
    slotKeys[b.id].every((key) => a.fx[key] === b.fx[key]),
);

type LaneProps = { key?: string; track: Track; before?: ReactNode };
function TrackDevices({ track, before }: LaneProps) {
  const lane = useDeviceScroll();
  const library = useConsole((s) => s.library);
  const rate = useTransport((s) => s.rate) || mixRate();
  const strip = stripFor(track, library);
  const fx = useInsertValues(strip, lane);
  return (
    <div
      className="device-lane"
      ref={lane}
      tabIndex={0}
      role="region"
      aria-label="Inserts"
      data-device-track={track.id}
      data-lane-track={track.id}
      data-bypass={!fx.enabled}
      onKeyDown={navigateDevices}
    >
      {before}
      {fx.order.map((id, index) => (
        <Slot key={id} track={track.id} id={id} index={index} rate={rate} strip={strip} fx={fx} />
      ))}
      <DeviceOutput track={track} strip={strip} enabled={fx.enabled} />
    </div>
  );
}

export function DeviceLane({ track, before }: LaneProps) {
  return <TrackDevices key={track.id} track={track} before={before} />;
}
