import { pulse, beatsBetween } from '../../lib/console/tempo';
import { midiClock, midiMotion, activeChords, type Lanes } from '../../lib/console/midiLanes';
import { padPitch } from '../../lib/console/sampler';
import { parts, drumNames } from '../../lib/console/sparksTypes';
import { useLayoutEffect, useRef, useMemo, useState } from 'react';
import { usePerformance } from '../../lib/console/midiPerformance';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { blackKey, noteName } from '../../lib/console/instrument';
import {
  chordVoices,
  chordReadout,
  performedNotes,
  currentStep,
  sparksDisplay,
  progressionPlayback,
  type Clock,
  type Chords,
  type Sequencer,
} from '../../lib/console/midiDevices';
import { clamp, type Track } from '../../lib/console/model';
import { useConsole } from '../../lib/console/session';
import { useTransport, transport } from '../../lib/console/transport';
import type { ProgressionStep } from '../../lib/console/progression';
import { useReadout } from './laneReadout';
import { editDevice } from './midiDeviceEdit';

// Clock changes should repaint two columns, never reconcile every
// pad, note control and SVG element on each step. Only paging needs a
// React state update. Clear the old marker when changing tabs or grids.
export function useStepMarker<T extends Element>(
  clock: Clock,
  count: number,
  layout = 0,
  follow?: (n: number) => void,
  lanes?: Lanes,
) {
  const ref = useRef<T>(null);
  const previousPage = useRef(-1);
  const bpm = useConsole((s) => pulse(s.project));
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const groups: Element[][] = [];
    el.querySelectorAll('[data-slot]').forEach((node) => {
      const i = Number(node.getAttribute('data-slot'));
      (groups[i] ??= []).push(node);
    });
    let at = -2;
    const clear = () => {
      for (const node of groups[at] ?? []) node.removeAttribute('data-play');
    };
    const update = (s: ReturnType<typeof transport>) => {
      const next =
        (clock.enabled || lanes) && (s.phase === 'playing' || s.phase === 'recording')
          ? currentStep(clock, s.seconds, bpm, count, lanes)
          : -1;
      if (at === next) return;
      const page = Math.floor(next / 16);
      if (follow && page >= 0 && previousPage.current !== page) follow(page * 16);
      previousPage.current = page;
      clear();
      at = next;
      for (const node of groups[at] ?? []) node.setAttribute('data-play', 'true');
    };
    update(transport());
    const stop = useTransport.subscribe(update);
    return () => {
      stop();
      clear();
    };
  }, [clock, count, layout, bpm, follow, lanes]);
  return ref;
}
export function StepDisplay({ s, track }: { s: Sequencer; track: Track }) {
  const [start, set] = useState(0);
  const offset = Math.min(start, Math.floor((s.count - 1) / 16) * 16);
  // For shuffle, stay on the user's page rather than jumping between
  // distant steps. The page changes only when playback crosses a page.
  const marker = useStepMarker<HTMLDivElement>(
    s,
    s.count,
    offset,
    s.mode !== 'shuffle' && s.count > 16 ? set : undefined,
    midiMotion(track.mix.curves).sequence,
  );
  const pad = track.instrument.sampler;
  const pitch = pad?.mode === 'slices' ? padPitch(pad, 0) : track.instrument.patch.kit === 'off' ? 60 : 36;
  return (
    <div className="mini-steps" ref={marker}>
      {s.count > 16 && (
        <button aria-label="Previous 16 steps" onClick={() => set(offset - 16)} disabled={!offset}>
          <ChevronLeft size={14} />
        </button>
      )}
      <div>
        {Array.from({ length: Math.min(16, s.count - offset) }, (_, j) => {
          const i = j + offset;
          const notes = s.steps[i] ?? [];
          return (
            <button
              key={i}
              aria-label={'Step ' + (i + 1)}
              title={'Step ' + (i + 1) + (notes.length ? ' · ' + notes.map((n) => noteName(n.pitch)).join(' ') : '')}
              aria-pressed={!!notes.length && !s.muted?.includes(i)}
              data-slot={i}
              onClick={() => {
                const steps = Array.from(
                  { length: Math.max(s.count, s.steps.length) },
                  (_, index) => s.steps[index] ?? [],
                );
                const muted = new Set(s.muted);
                if (!notes.length) steps[i] = [{ pitch, velocity: 96, length: 1, chance: 100 }];
                if (!notes.length || muted.has(i)) muted.delete(i);
                else muted.add(i);
                editDevice(track, 'sequence', {
                  ...(!notes.length && { steps, preset: undefined, origin: undefined }),
                  muted: [...muted],
                });
              }}
            >
              {i + 1}
            </button>
          );
        })}
      </div>
      {s.count > 16 && (
        <button aria-label="Next 16 steps" onClick={() => set(offset + 16)} disabled={offset + 16 >= s.count}>
          <ChevronRight size={14} />
        </button>
      )}
    </div>
  );
}

export function PhraseDisplay({ track }: { track: Track }) {
  const bpm = useConsole((s) => pulse(s.project));
  const beats = useConsole((s) => s.project.beats);
  const lanes = midiMotion(track.mix.curves).melody;
  const clock = lanes && midiClock(track.midiDevices, 'melody', bpm, lanes);
  const repeat = useTransport((s) => (clock ? Math.floor(clock.slotAt(s.seconds) / clock.count) : 0));
  const { phrase: m, pitches } = useMemo(
    () =>
      sparksDisplay(
        track,
        { bpm: typeof bpm === 'number' ? bpm : bpm[0].bpm, beats, tempo: Array.isArray(bpm) ? bpm : undefined },
        repeat,
      ),
    [track, bpm, beats, repeat],
  );
  const n = m.tokens.length,
    marker = useStepMarker<SVGSVGElement>(m, n, 0, undefined, lanes);
  if (m.part === 'percussion') {
    const slot = 640 / n;
    return (
      <svg ref={marker} viewBox="0 0 640 108" preserveAspectRatio="none" role="img" aria-label="Sparks · Percussion">
        {m.tokens.map((_, i) => (
          <g key={i} data-slot={i}>
            <rect x={slot * i} width={slot} height={108} fill={i % m.division === 0 ? '#edece7' : 'transparent'} />
            {m.groove?.[i]?.map((h) => (
              <rect
                key={h.voice}
                x={slot * i + 1}
                y={(7 - h.voice) * 13 + 3}
                width={slot - 2}
                height={11}
                rx={2}
                fill={['#113ba6', '#00786c', '#b86019', '#dc8022', '#6750a8', '#ad3871', '#147fa1', '#147fa1'][h.voice]}
                opacity={0.23 + h.velocity * 0.006}
              >
                <title>
                  {drumNames[h.voice]} · {h.velocity}
                </title>
              </rect>
            ))}
          </g>
        ))}
      </svg>
    );
  }
  const sounding = pitches.filter((p) => p !== undefined);
  const max = (sounding.length ? Math.max(...sounding) : 0) + 1,
    min = (sounding.length ? Math.min(...sounding) : 0) - 1;
  const slot = 640 / n,
    dy = 108 / (max - min + 1);
  return (
    <svg
      ref={marker}
      viewBox="0 0 640 108"
      preserveAspectRatio="none"
      role="img"
      aria-label={'Sparks · ' + parts[m.part ?? 'melody'] + ' · ' + sounding.length + ' notes'}
    >
      {m.tokens.map((t, i) => {
        let length = 1;
        while (m.tokens[i + length] === 1) length++;
        return (
          <g key={i} data-slot={i}>
            <rect x={slot * i} width={slot} height={108} fill={i % m.division === 0 ? '#edece7' : 'transparent'} />
            {t > 1 && (
              <rect
                x={slot * i + 1}
                y={(max - pitches[i]) * dy}
                width={Math.max(1, slot * length - 2)}
                height={dy * 0.88}
                rx={2}
                fill="#1745b6"
              >
                <title>{noteName(pitches[i])}</title>
              </rect>
            )}
          </g>
        );
      })}
    </svg>
  );
}

export function useVoicing(track: Track, example: number) {
  const motion = midiMotion(track.mix.curves).chords;
  const c = useReadout<Chords>(
    useMemo(
      () => (motion ? (time: number) => activeChords(track, time) : () => track.midiDevices?.chords),
      [motion, track],
    ),
    24,
  );
  const performance = useConsole((s) => performedNotes(track, s.project));
  const read = useMemo(() => chordReadout(performance), [performance]);
  const held = usePerformance((s) => s.held.find((h) => h.track === track.id));
  const active = useTransport((s) =>
    c.enabled && (s.phase === 'playing' || s.phase === 'recording' || s.phase === 'paused')
      ? read(s.seconds)
      : undefined,
  );
  const root = held?.event.pitch ?? active ?? example;
  return {
    root,
    voices: (held?.voices ?? chordVoices(root, 100, motion ? c : { ...c, enabled: true })).map((n) => n.pitch),
  };
}

export function CurrentChord({ track }: { track: Track }) {
  const c = track.midiDevices.chords;
  const voicing = useVoicing(track, 60 + c.key);
  return <ChordDisplay c={c} {...voicing} />;
}

export function ChordDisplay({ c, root = 60 + c.key, voices: held }: { c: Chords; root?: number; voices?: number[] }) {
  const voices = held ?? chordVoices(root, 100, { ...c, enabled: true }).map((n) => n.pitch);
  const bottom = Math.min(root, voices[0]);
  const lo = bottom - (bottom % 12);
  const hi = Math.max(root + 12, voices.at(-1));
  let x = 0;
  const keys = Array.from({ length: hi - lo + 1 }, (_, i) => {
    const pitch = lo + i,
      black = blackKey(pitch),
      left = x;
    if (!black) x += 20;
    return { pitch, black, left };
  });
  return (
    <svg
      viewBox={'0 0 ' + x + ' 64'}
      preserveAspectRatio="none"
      role="img"
      aria-label={'Chord · ' + voices.map(noteName).join(' ')}
    >
      {keys
        .sort((a, b) => Number(a.black) - Number(b.black))
        .map(({ pitch, black, left }) => (
          <rect
            key={pitch}
            x={left - (black ? 6 : 0)}
            width={black ? 12 : 20}
            height={black ? 39 : 64}
            stroke={black ? '#34312c' : '#c5c0b9'}
            fill={voices.includes(pitch) ? (pitch === root ? '#067d72' : '#1748bd') : black ? '#35322f' : '#fffefa'}
            rx={1}
          >
            <title>{noteName(pitch)}</title>
          </rect>
        ))}
    </svg>
  );
}

export function useProgressionDisplay(track: Track) {
  const c = track.midiDevices.chords;
  const bpm = useConsole((s) => pulse(s.project));
  const p = c.progression;
  const motion = midiMotion(track.mix.curves);
  const { voices, steps } = progressionPlayback(c, bpm, motion);
  const n = p.degrees.length;
  const index = useTransport((s) =>
    clamp(Math.floor(beatsBetween(bpm, p.start, s.seconds) / p.beats + 1e-8), -1, n * p.repeats),
  );
  const playing = useTransport((s) => ['playing', 'recording', 'paused'].includes(s.phase));
  const active =
    playing && index >= 0 && index < n * p.repeats && (steps?.[index]?.enabled ?? c.enabled) ? index % n : -1;
  const offset = clamp(Math.floor(index / n), 0, p.repeats - 1) * n;
  const rows = useMemo(() => (voices.length === n ? voices : voices.slice(offset, offset + n)), [voices, n, offset]);
  return { rows, active };
}
export function LiveProgression({ track }: { track: Track }) {
  return <ProgressionDisplay {...useProgressionDisplay(track)} />;
}
export function ProgressionDisplay({ rows: steps, active: current }: { rows: ProgressionStep[]; active: number }) {
  const pitches = steps.flatMap((s) => s.pitches);
  const lo = Math.min(...pitches) - 1;
  const dy = 108 / (Math.max(...pitches) - lo + 2),
    dx = 640 / steps.length;
  return (
    <svg
      viewBox="0 0 640 108"
      preserveAspectRatio="none"
      role="img"
      aria-label={'Voicings · ' + steps.map((s) => s.name).join(' · ')}
    >
      {steps.map(({ name, pitches }, i) => (
        <g key={i}>
          <rect x={i * dx} width={dx} height={108} fill={i === current ? '#f3d894' : i % 2 ? '#eeece8' : '#faf9f6'} />
          {pitches.map((p) => (
            <rect
              key={p}
              x={i * dx + 2}
              y={108 - (p - lo + 0.75) * dy}
              width={dx - 4}
              height={clamp(dy * 0.82, 3, 9)}
              rx={1.5}
              fill={p === pitches[0] ? '#007467' : '#1341b4'}
            >
              <title>
                {name} · {noteName(p)}
              </title>
            </rect>
          ))}
        </g>
      ))}
    </svg>
  );
}
