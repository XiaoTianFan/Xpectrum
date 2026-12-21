import { useSyncExternalStore } from 'react';
import { useAppStore } from '../../store';
import { sourceTimes } from '../../lib/processors/ambienceMatch';
import type { Dereverb } from '../../lib/processors/envelope';
import {
  responseAt,
  roomBands,
  roomSettings,
  type RoomEvidence,
  type RoomProfile,
} from '../../lib/processors/roomCurve';
import { learnedRoom, onProfile } from '../../lib/processors/render';
import { parameterReset } from '../parameterReset';
import { Slider } from './Controls';

function ImpulseResponse({
  settings,
  profile,
  evidence,
}: {
  settings: Dereverb;
  profile: RoomProfile;
  evidence?: RoomEvidence;
}) {
  const tap = evidence?.tap;
  const measured = profile.measured;
  const manual = settings.mode === 'manual';
  const bands = roomBands(profile, settings);
  const estimate =
    settings.mode === 'adjusted'
      ? 'Adjusted'
      : manual
        ? 'Manual'
        : measured
          ? 'Isolated tail'
          : profile.confidence < 0.5 || evidence?.weak
            ? 'Low confidence'
            : 'Estimated';
  const max = Math.ceil(Math.max(settings.decay * 1.05, (tap?.ms ?? 0) * 1.1, settings.early * 2) / 50) * 50;
  const x = (ms: number) => 30 + (220 * ms) / max;
  const y = (db: number) => 10 - Math.min(0, Math.max(-60, db)) * 1.4;
  const points = bands.length
    ? Array.from({ length: 121 }, (_, i) => {
        const t = (max * i) / 120;
        return x(t) + ',' + y(responseAt(bands, t));
      }).join(' ')
    : '';
  const marker = x(settings.early);
  const peaks = measured?.peaks
    .map((p, i) => (i * measured.step <= max && p > -60 ? 'M' + x(i * measured.step) + ' 94V' + y(p) : ''))
    .join('');
  const basis = profile.decay ? 'Estimated RT60 ' + profile.decay + ' ms' : 'No diffuse decay found';
  return (
    <figure className="room-profile room-response">
      <figcaption>
        <span>Impulse response</span>
        <span>{estimate}</span>
      </figcaption>
      <svg
        role="img"
        viewBox="0 0 258 114"
        aria-label={'Estimated impulse response. ' + basis + '. Early sound kept for ' + settings.early + ' ms.'}
      >
        {[0, -20, -40, -60].map((db) => (
          <g key={db}>
            <text x={25} y={y(db) + 3} textAnchor="end">
              {db === 0 ? '0 dB' : db}
            </text>
            <path d={'M30 ' + y(db) + 'H250'} stroke="#dedbd4" />
          </g>
        ))}
        {[0, 1, 2].map((i) => (
          <text key={i} x={x((max * i) / 2)} textAnchor={i === 2 ? 'end' : i === 0 ? 'start' : 'middle'} y={109}>
            {(max * i) / 2}
            {i === 2 ? ' ms' : ''}
          </text>
        ))}
        <rect x={30} y={10} width={marker - 30} height={84} fill="var(--ink)" fillOpacity={0.1} />
        <path d={'M' + marker + ' 10V94'} stroke="var(--ink)" strokeDasharray="3 2" />
        {points && <polygon points={'30,94 ' + points + ' 250,94'} fill="currentColor" opacity={0.09} />}
        {peaks && <path d={peaks} stroke="#837c74" opacity={0.68} />}
        <path d="M30 94V10" stroke="var(--ink)" strokeWidth="2.2" />
        {points && (
          <polyline
            points={points}
            stroke="currentColor"
            strokeWidth="2"
            strokeDasharray={manual ? '4 2' : undefined}
            fill="none"
          />
        )}
        {tap && (
          <g fill="#b65323">
            <path d={'M' + x(tap.ms) + ' 94V' + y(tap.db)} stroke="#b65323" strokeWidth="2" />
            <circle cx={x(tap.ms)} cy={y(tap.db)} r="2.5" />
          </g>
        )}
      </svg>
      {tap && (
        <div className="room-tap">
          Echo · {tap.ms.toFixed(1)} ms · {tap.db.toFixed(1)} dB
        </div>
      )}
      {bands.length > 0 && !manual && (
        <div className="room-bands" aria-label="Band decay times">
          {[bands[0], bands[Math.floor(bands.length / 2)], bands[bands.length - 1]].map((b) => (
            <span key={b.hz}>
              {b.hz >= 1000 ? b.hz / 1000 + ' kHz' : b.hz + ' Hz'}
              <b>{Math.round(b.decay)} ms</b>
            </span>
          ))}
        </div>
      )}
    </figure>
  );
}

export function RoomControls({ value: v, learning }: { value: Dereverb; learning: boolean }) {
  const { setEffect } = useAppStore.getState();
  const d = useAppStore.getInitialState().trackTools.dereverb;
  const audio = useAppStore((s) => s.audioHistory[s.currentHistoryIndex]?.audioBuffer);
  const selections = useAppStore((s) => s.selections);
  const inverted = useAppStore((s) => s.selectionInverted);
  const evidence = useAppStore((s) =>
    s.monitor?.kind === 'rendered' && s.monitor.effect === v ? s.monitor.roomEvidence : undefined,
  );
  const room = useSyncExternalStore(onProfile, () => learnedRoom(audio, v.scope));
  const effective = roomSettings(v, room);
  const manual = v.mode === 'manual';
  const reset = () => setEffect({ ...v, mode: 'auto', scope: undefined, decay: d.decay, early: d.early });
  const selection = () =>
    setEffect({
      ...v,
      mode: 'auto',
      scope: sourceTimes(audio.length, selections, inverted),
      decay: d.decay,
      early: d.early,
    });
  const edit = (change: Partial<Dereverb>) =>
    setEffect({ ...effective, mode: manual ? 'manual' : 'adjusted', ...change });
  return (
    <>
      <div className="fx-segment" role="group" aria-label="Learn room profile" {...parameterReset(reset)}>
        <button aria-pressed={v.mode === 'auto' && !v.scope} onClick={reset} title="Learn from the whole recording">
          Auto
        </button>
        <button
          aria-pressed={v.mode === 'auto' && !!v.scope}
          disabled={!selections.length}
          onClick={selection}
          title="Learn from the current selection times"
        >
          Selection
        </button>
        <button aria-pressed={manual} onClick={() => edit({ mode: 'manual' })}>
          Manual
        </button>
      </div>
      {v.scope && !manual && <p>Learned from selected times · Processing the whole track.</p>}
      {room && (room.decay > 0 || evidence?.tap) && (
        <ImpulseResponse settings={effective} profile={room} evidence={evidence} />
      )}
      {!room ? (
        <p role="status">
          {learning ? 'Learning room response…' : 'Enable Preview with Reduction above zero to learn the room.'}
        </p>
      ) : !room.decay ? (
        <p role="status">No clear decay. Select a sound and its tail, then tap Selection, or set the decay manually.</p>
      ) : (
        <p>
          Learned RT60 · {room.decay} ms. Blue protects early sound. Teal shows the modeled decay.
          {room.measured ? ' Gray marks recorded peaks.' : ''}
        </p>
      )}
      {evidence?.weak && !manual && !!room?.decay && (
        <p className="fx-caution">Very little late sound. Check the removed signal before applying.</p>
      )}
      <Slider
        name="Profile smoothing"
        min={0}
        max={100}
        value={v.smoothing}
        neutral={d.smoothing}
        unit="%"
        disabled={manual || !room?.decay}
        change={(smoothing) => setEffect({ ...v, smoothing })}
      />
      <Slider
        name="Room decay (RT60)"
        min={150}
        max={4000}
        step={10}
        log
        unit="ms"
        value={effective.decay}
        neutral={(!manual && room?.decay) || d.decay}
        change={(decay) => edit({ decay })}
      />
      <Slider
        name="Keep early sound"
        min={15}
        max={150}
        unit="ms"
        value={effective.early}
        neutral={(!manual && room?.early) || d.early}
        change={(early) => edit({ early })}
      />
    </>
  );
}
