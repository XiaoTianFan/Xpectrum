import { useRide, useTrim } from './liveControls';
import { useEffect, useMemo, useRef } from 'react';
import { AudioLines, Waypoints } from 'lucide-react';
import { useAppStore } from '../../store';
import { popup } from '../../lib/console/actions';
import { canRoute } from '../../lib/console/graph';
import { clamp, dB, faderLabel, mutedDb, type Strip, type Track } from '../../lib/console/model';
import { change, useConsole } from '../../lib/console/session';
import { clearClips, levels } from '../../lib/console/transport';
import { automate, inspect } from './desk';
import { DeviceCard, DeviceControls, DeviceKnob } from './DeviceControls';
import { updateInsert } from './insertControls';
import { schedule, useMixerTime, watchMeter } from './mixerClock';
import { AddSend, SendStack } from './RackSlots';
import { MuteSolo } from './Timeline';

function Peak({ id, name }: { id: string; name: string }) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const el = ref.current;
    const bars = el.querySelectorAll('i');
    const peak = el.querySelector('output');
    const values = [0, 0];
    let last = 0,
      held = -Infinity,
      holdUntil = 0;
    return watchMeter(el, (now) => {
      const v = levels.get(id),
        elapsed = (now - last) / 1000;
      last = now;
      let pending = false;
      for (let i = 0; i < 2; i++) {
        const current = dB((i ? v?.right : v?.left) ?? 0);
        const target = clamp((current + 60) / 66, 0, 1);
        const next = Math.max(target, values[i] - elapsed * 0.9);
        if (values[i] !== next) bars[i].style.transform = 'scaleX(' + next + ')';
        if (next > target) pending = true;
        values[i] = next;
      }
      if (!!v?.over !== (el.dataset.over === 'true')) el.dataset.over = String(!!v?.over);
      const level = dB(Math.max(v?.left ?? 0, v?.right ?? 0));
      if (el.dataset.reset) {
        delete el.dataset.reset;
        held = -Infinity;
        peak.value = '−∞';
      }
      if (level > held || (now >= holdUntil && level > mutedDb)) {
        held = level;
        holdUntil = now + 1000;
        const text = faderLabel(level);
        if (peak.value !== text) peak.value = text;
      }
      return pending;
    });
  }, [id]);
  return (
    <button
      className="device-peak"
      type="button"
      ref={ref}
      aria-label={'Clear clipping · ' + name}
      title="Stereo peaks · −60 to +6 dBFS · Click to clear"
      onClick={() => {
        ref.current.dataset.reset = 'true';
        clearClips(id);
        schedule();
      }}
    >
      <span className="device-peak-bars">
        <span data-channel="L">
          <i />
        </span>
        <span data-channel="R">
          <i />
        </span>
        <small aria-hidden="true">
          {[-60, -48, -36, -24, -12, 0].map((db) => (
            <b key={db} style={{ left: ((db + 60) / 66) * 100 + '%' }}>
              {db}
            </b>
          ))}
        </small>
      </span>
      <span className="device-peak-value">
        <output aria-live="off" aria-label={'Peak dBFS · ' + name}>
          −∞
        </output>{' '}
        dBFS
      </span>
    </button>
  );
}

function Destination({ track, tracks }: { track: Track; tracks: Track[] }) {
  const busy = useAppStore((s) => s.isProcessing);
  const choices = useMemo(
    () =>
      tracks.filter(
        (target) =>
          target.id === track.output ||
          ((target.kind === 'bus' || target.kind === 'aux' || target.kind === 'master') &&
            !track.sends.some((s) => s.to === target.id) &&
            canRoute(tracks, track.id, target.id)),
      ),
    [track, tracks],
  );
  return (
    <div className="device-destination">
      {track.kind === 'master' ? (
        <button type="button" onClick={() => popup('io')} disabled={busy}>
          <AudioLines size={15} />
          Audio I/O
        </button>
      ) : (
        <>
          <select
            aria-label={'Output · ' + track.name}
            title={'Output · ' + (choices.find((t) => t.id === track.output)?.name ?? 'Master')}
            value={track.output}
            onChange={(e) => change(track.id, { output: e.target.value }, 'Route ' + track.name)}
          >
            {choices.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
          {!track.sends.length && <AddSend t={track} tracks={tracks} named />}
        </>
      )}
    </div>
  );
}

export function DeviceOutput({ track, strip, enabled }: { track: Track; strip: Strip; enabled: boolean }) {
  const tracks = useConsole((s) => s.project.tracks);
  const ref = useRef<HTMLDivElement>(null);
  const { gain, pan, curves } = strip;
  const writing = useRide(track.id);
  const time = useMixerTime(curves.gain.length > 1 || curves.pan.length > 1, ref);
  const level = useTrim(track.id, 'gain', gain, curves.gain, time);
  const balance = useTrim(track.id, 'pan', pan, curves.pan, time);
  const knobPan = balance.value;
  return (
    <>
      {!!track.sends.length && (
        <DeviceCard
          title="Sends"
          deviceId="sends"
          className="device-sends"
          icon={<Waypoints size={14} />}
          actions={<AddSend t={track} tracks={tracks} named />}
          open={() => inspect(track.id, 'Sends')}
          description="Edit sends"
        >
          <SendStack t={track} tracks={tracks} strip={strip} rowsOnly />
        </DeviceCard>
      )}
      <DeviceCard
        title="Output"
        deviceId="output"
        className="device-output"
        open={() => inspect(track.id)}
        description={'Channel settings · ' + track.name}
        actions={
          <>
            <button
              type="button"
              className="device-rack-switch"
              data-lane-key="fx.enabled"
              aria-label="Enable all inserts"
              aria-pressed={enabled}
              disabled={!writing && !!curves['fx.enabled']?.length}
              title={enabled ? 'Bypass all inserts' : 'Restore insert chain'}
              onClick={() => updateInsert(track.id, { enabled: !enabled })}
            >
              FX
            </button>
            <MuteSolo track={track} />
          </>
        }
      >
        <Peak id={track.id} name={track.name} />
        <div ref={ref}>
          <DeviceControls columns={2}>
            <DeviceKnob
              label="Gain"
              name="Output gain"
              lane="gain"
              min={mutedDb}
              max={12}
              step={0.1}
              value={level.value}
              neutral={0}
              unit="dB"
              effective={curves.gain.length ? level.effective : undefined}
              update={level.update}
              automate={() => automate(track.id, 'gain')}
            />
            <DeviceKnob
              label="Pan"
              name="Output pan"
              lane="pan"
              min={-100}
              max={100}
              value={knobPan}
              neutral={0}
              display={knobPan ? (knobPan < 0 ? 'L ' : 'R ') + Math.abs(knobPan) : 'Center'}
              effective={curves.pan.length ? balance.effective : undefined}
              update={balance.update}
              automate={() => automate(track.id, 'pan')}
            />
          </DeviceControls>
        </div>
        <Destination track={track} tracks={tracks} />
      </DeviceCard>
    </>
  );
}
