import { transport } from '../../lib/console/transport';
import {
  auditionChannel,
  auditionWheels,
  noteOn,
  performanceState,
  releaseKeys,
} from '../../lib/console/midiPerformance';
import { editedSource } from '../../lib/console/model';
import { navigate, onConsole, useStudio } from '../../lib/console/actions';
import { padPitch } from '../../lib/console/sampler';
import { check, type Job } from '../jobs';
import type { Args } from '../catalog';
import { instrument, only, read, liveRevision } from './context';

// Agent notes have their own key and pedal identities. A release cannot
// silence the player's keyboard or accidentally latch to a hardware pedal.
type Audition = {
  connection?: AbortSignal;
  release: () => void;
  prefix: string;
  auditionId: string;
  keys: { pitch: number; velocity: number; pad?: number }[];
  bend: number;
  modulation: number;
  until: number;
};
const banks = new Map<string, Audition>();
export function auditions(connection?: AbortSignal) {
  const result = [];
  for (const [track, b] of banks) {
    if (b.connection !== connection || !performanceState().held.some((h) => h.pedal === b.prefix)) continue;
    result.push({
      track,
      auditionId: b.auditionId,
      keys: b.keys,
      bend: b.bend,
      modulation: b.modulation,
      expiresIn: Math.max(0, (b.until - performance.now()) / 1000),
    });
  }
  return result;
}
export function playKeys(a: Args<'console_transport'>, job: Job) {
  only(
    a,
    'action',
    'ifConsoleRevision',
    'ifPlaybackId',
    'track',
    'auditionId',
    'bend',
    'modulation',
    ...(a.action === 'keys' ? ['keys', 'duration'] : []),
  );
  check(a.track, 'Specify an instrument track.');
  const c = read(a);
  const t = instrument(c, a.track);
  const prior = banks.get(t.id);
  check(!prior || prior.connection === job.connection, 'Another client is auditioning this instrument.', 'BUSY');
  if (a.auditionId || a.action === 'expression')
    check(
      a.auditionId && a.auditionId === prior?.auditionId,
      'This audition ended. Play keys first.',
      'STALE_AUDITION',
    );
  if (a.action === 'expression') {
    check(a.bend !== undefined || a.modulation !== undefined, 'Set pitch bend, modulation or both.');
    const bend = a.bend ?? prior.bend,
      modulation = a.modulation ?? prior.modulation;
    check(
      auditionWheels(t.id, prior.prefix, bend, modulation),
      'This audition is no longer sounding.',
      'STALE_AUDITION',
    );
    Object.assign(prior, { bend, modulation });
    return { revision: liveRevision(), track: t.id, auditionId: prior.auditionId, bend, modulation };
  }
  check(a.keys, 'Specify keys or an empty array to release them.');
  if (!a.keys.length) {
    check(
      a.duration === undefined && a.bend === undefined && a.modulation === undefined,
      'Release only needs a track and empty keys.',
    );
    prior?.release();
    return { revision: liveRevision(), track: t.id, keys: [] };
  }
  check(!editedSource(t, c.library), 'Select the live instrument before auditioning keys.');
  check(!document.hidden, 'Bring the tab to the foreground or use console_render with probe.', 'PLAYBACK_UNAVAILABLE');
  check(!a.auditionId, 'Start a new audition without an auditionId.');
  const keyboard = performanceState();
  check(
    transport().phase === 'playing' || !keyboard.held.some((h) => h.track !== t.id),
    'Another instrument is being auditioned. Release its notes first or use console_render with probe.',
    'BUSY',
  );
  const p = t.instrument.sampler;
  const keys = a.keys.map((key) => {
    const k = { ...key, velocity: key.velocity ?? keyboard.velocity };
    if (k.pad === undefined) {
      check(k.pitch !== undefined, 'Provide a MIDI pitch or mapped pad number for every key.');
      return { ...k, pitch: k.pitch };
    }
    check(p && p.mode !== 'keys' && k.pad <= p.slices.length, 'Use a mapped sampler pad number.');
    return { ...k, pitch: padPitch(p, k.pad - 1) };
  });
  const duration = a.duration ?? 0.5;
  if (!onConsole(useStudio.getState())) navigate('console');
  prior?.release();
  const auditionId = crypto.randomUUID();
  const prefix = 'agent:' + auditionId + ':';
  const wheels = { bend: a.bend ?? 0, modulation: a.modulation ?? 0 };
  const release = () => {
    clearTimeout(timer);
    job.connection?.removeEventListener('abort', release);
    if (banks.get(t.id)?.release === release) banks.delete(t.id);
    releaseKeys(prefix);
  };
  const timer = window.setTimeout(release, duration * 1000);
  banks.set(t.id, {
    connection: job.connection,
    release,
    prefix,
    auditionId,
    keys,
    ...wheels,
    until: performance.now() + duration * 1000,
  });
  job.connection?.addEventListener('abort', release, { once: true });
  try {
    for (const [i, k] of keys.entries()) {
      const id = prefix + i;
      noteOn(
        id,
        k.pitch,
        k.velocity,
        t.id,
        prefix,
        auditionChannel,
        k.pad === undefined ? undefined : k.pad - 1,
        wheels,
      );
      check(
        performanceState().held.some((h) => h.key === id),
        'Instrument playback is unavailable. Use console_render with probe.',
        'PLAYBACK_UNAVAILABLE',
      );
    }
  } catch (e) {
    release();
    throw e;
  }
  return { revision: liveRevision(), track: t.id, keys, duration, auditionId, ...wheels };
}
