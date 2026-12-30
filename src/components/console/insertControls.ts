import { ride } from './liveControls';
import { canRecord } from '../../lib/console/automationRecorder';
import { create } from 'zustand';
import { newStrip, stripFor, type Insert } from '../../lib/console/model';
import { mix, session } from '../../lib/console/session';
import { insertGroups, resolveInsert, toneKeys, toneShapes, type BandKey, type InsertId } from '../../lib/console/rack';

// Keep the active band when opening the editor from the compact device.
// Only the latest selection is needed, never a registry of closed tracks.
const useBand = create<{ track?: string; band?: BandKey }>(() => ({}));
export function useEQBand(track: string, fallback: BandKey = 'highpass') {
  const selected = useBand((s) => (s.track === track ? s.band : undefined));
  return [selected ?? fallback, (band: BandKey) => useBand.setState({ track, band })] as const;
}

// A preset or multi-axis drag must never overwrite an automated control.
// Read the latest base strip on each change so rapid gestures compose.
export function updateInsert(track: string, delta: Partial<Insert>, gesture?: string) {
  const { project, library } = session();
  const current = project.tracks.find((t) => t.id === track);
  if (!current) return;
  const { fx, curves } = stripFor(current, library);
  if (canRecord(session(), track) && !delta.order) {
    const values: Record<string, number> = {};
    for (const [key, v] of Object.entries(delta))
      values['fx.' + key] = typeof v === 'string' ? toneShapes.indexOf(v as (typeof toneShapes)[number]) : Number(v);
    if (ride(track, values)) return;
  }
  const changes = Object.entries(delta).filter(([key, v]) => !curves['fx.' + key]?.length && v !== fx[key]);
  if (!changes.length) return;
  mix(track, { fx: { ...fx, ...Object.fromEntries(changes) } }, gesture && 'insert-' + track + '-' + gesture);
}

const neutral = resolveInsert(newStrip().fx);
export function resetInsert(track: string, id: InsertId) {
  const delta = Object.fromEntries(Object.keys(insertGroups[id]).map((key) => [key, neutral[key]]));
  if (id === 'eq') for (const key of toneKeys) delta[key + 'Shape'] = neutral[key + 'Shape'];
  updateInsert(track, delta);
}

export const bands = {
  highpass: 'Low cut',
  bass: 'Bass',
  body: 'Low mid',
  mid: 'Mid',
  presence: 'High mid',
  treble: 'Treble',
  lowpass: 'High cut',
};
export const settings: Record<Exclude<InsertId, 'eq'>, { name: string; patch: Partial<Insert> }[]> = {
  compressor: [
    { name: 'Vocal', patch: { threshold: -21, ratio: 3, attack: 6, release: 85, knee: 8, makeup: 2, blend: 100 } },
    { name: 'Drums', patch: { threshold: -17, ratio: 5, attack: 24, release: 76, knee: 3, makeup: 1, blend: 72 } },
    { name: 'Mix bus', patch: { threshold: -14, ratio: 2, attack: 30, release: 220, knee: 10, makeup: 1, blend: 100 } },
  ],
  echo: [
    { name: 'Slap', patch: { echo: 16, delayMs: 93, feedback: 8, pingPong: 0, echoTone: 5800 } },
    { name: 'Tape', patch: { echo: 20, delayMs: 270, feedback: 44, pingPong: 10, echoTone: 3200 } },
    { name: 'Ping-pong', patch: { echo: 30, delayMs: 375, feedback: 60, pingPong: 100, echoTone: 8000 } },
  ],
  resonator: [
    {
      name: 'Crystal',
      patch: {
        resonance: 26,
        tuneHz: 587.3,
        dispersion: 100,
        ringTime: 3.1,
        absorption: 23,
        splitCents: 5,
        excitation: -3,
      },
    },
    {
      name: 'Hollow wood',
      patch: {
        resonance: 43,
        tuneHz: 146.8,
        dispersion: 72,
        ringTime: 0.3,
        absorption: 70,
        splitCents: 0,
        excitation: 0,
      },
    },
    {
      name: 'Wire choir',
      patch: {
        resonance: 33,
        tuneHz: 220,
        dispersion: 0,
        ringTime: 4.8,
        absorption: 31,
        splitCents: 11,
        excitation: -4,
      },
    },
    {
      name: 'Porcelain',
      patch: {
        resonance: 62,
        tuneHz: 830.6,
        dispersion: 52,
        ringTime: 0.71,
        absorption: 41,
        splitCents: 21,
        excitation: 1,
      },
    },
  ],
  reverb: [
    { name: 'Room', patch: { room: 16, decay: 0.6, predelay: 5, damping: 4500, roomWidth: 95 } },
    { name: 'Chamber', patch: { room: 21, decay: 1.5, predelay: 18, damping: 7300, roomWidth: 105 } },
    { name: 'Hall', patch: { room: 24, decay: 3.2, predelay: 32, damping: 5400, roomWidth: 125 } },
  ],
};

// Give the same multiaxis control a single chooser in both layouts.
export function graphLanes(id: InsertId, band: BandKey) {
  if (id === 'compressor')
    return { 'data-lane-key': 'fx.threshold', 'data-other-keys': 'fx.ratio fx.knee fx.makeup fx.blend' };
  if (id === 'echo')
    return { 'data-lane-key': 'fx.echo', 'data-other-keys': 'fx.delayMs fx.feedback fx.pingPong fx.echoTone' };
  if (id === 'resonator')
    return {
      'data-lane-key': 'fx.tuneHz',
      'data-other-keys': 'fx.dispersion fx.ringTime fx.absorption fx.splitCents fx.excitation fx.resonance',
    };
  if (id === 'reverb')
    return { 'data-lane-key': 'fx.room', 'data-other-keys': 'fx.decay fx.predelay fx.damping fx.roomWidth' };
  const key = 'fx.' + band;
  return {
    'data-lane-key': key,
    'data-other-keys':
      band === 'lowpass' || band === 'highpass'
        ? key + 'Q'
        : [key + 'Hz', key + 'Q', key + 'Shape', key + 'On'].join(' '),
  };
}
