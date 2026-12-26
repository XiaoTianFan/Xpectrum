import { useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { toggleAt } from '../../lib/console/curveEdit';
import { valueAt, type Point, type Track } from '../../lib/console/model';
import {
  instrumentAutomation,
  instrumentDiscreteAutomation,
  type InstrumentCurves,
} from '../../lib/console/instrument';
import { movesWindow, windowAt, type SampleWindow } from '../../lib/console/samplerWindow';
import { useTransport, type transport } from '../../lib/console/transport';

// Evaluate only active controls on a display clock. Sampling the actual
// timestamp (instead of rounding the value down to the last video frame)
// keeps a paused scrub exact. Do not invalidate a device for a flat lane.
export function useReadout<T>(read: (time: number) => T, hz = 20) {
  const snapshot: (s: ReturnType<typeof transport>) => T = useMemo(() => {
    let last = -Infinity;
    let value: T;
    return (s: ReturnType<typeof transport>) => {
      const t = s.seconds;
      if (last === t || ((s.phase === 'playing' || s.phase === 'recording') && t > last && t - last < 1 / hz))
        return value;
      last = t;
      value = read(t);
      return value;
    };
  }, [read, hz]);
  return useTransport(useShallow(snapshot));
}

export function useLaneReading(points: Point[] | undefined, fallback: number, stepped = true) {
  const read = useMemo(
    () => (points?.length ? (t: number) => (stepped ? toggleAt : valueAt)(points, t, fallback) : () => fallback),
    [points, fallback, stepped],
  );
  return useReadout<number>(read, stepped ? Infinity : 24);
}

const compactKeys = new Set(['balance', 'cutoff', 'attack', 'release', 'spread', 'drive', 'volume']);
export function useSynthReadout(track: Track, compact = false) {
  const { patch } = track.instrument;
  const { curves } = track.mix;
  const read = useMemo(() => {
    const continuous = instrumentAutomation.filter((p) => curves[p.id]?.length && (!compact || compactKeys.has(p.key)));
    const discrete = instrumentDiscreteAutomation.filter(
      (p) => curves[p.id]?.length && (!compact || p.key === 'filter'),
    );
    if (!continuous.length && !discrete.length) return () => patch;
    return (time: number) => {
      const out = { ...patch };
      for (const p of continuous) out[p.key] = valueAt(curves[p.id], time, patch[p.key]);
      for (const p of discrete) {
        const index = Math.round(toggleAt(curves[p.id], time, 0));
        Object.assign(out, { [p.key]: p.choices ? p.choices[index] : index });
      }
      return out;
    };
  }, [patch, curves, compact]);
  return useReadout<typeof patch>(read, compact ? 20 : 15);
}

export function useSampleWindow(track: Track) {
  const { sampler: patch, sample } = track.instrument;
  const { curves } = track.mix;
  const read = useMemo(
    () =>
      sample && movesWindow(patch, curves)
        ? (time: number) => windowAt(patch, sample, curves, time, {} as SampleWindow)
        : () => patch,
    [patch, sample, curves],
  );
  return useReadout<SampleWindow>(read, 24);
}

export function useSampleValues<K extends string>(
  curves: InstrumentCurves,
  patch: Record<K, number>,
  keys: readonly K[],
  prefix = 'sampler.',
) {
  const read = useMemo(() => {
    const active = keys.filter((k) => curves[prefix + k]?.length);
    if (!active.length) return () => patch;
    return (time: number) => {
      const values = { ...patch };
      for (const key of active) values[key] = valueAt(curves[prefix + key], time, patch[key]);
      return values;
    };
  }, [curves, patch, keys, prefix]);
  return useReadout<typeof patch>(read);
}
