import { dbToGain, type Project } from './model';
import { devices, inputChoices, setDevices, type DeviceConfig } from './devices';
import type { RecordOptions } from './takes';

export type CaptureDefaults = {
  preferArmed: boolean;
  replace: boolean;
  crossfade: number;
  backing: boolean;
  punch: boolean;
  bars: number;
  monitor: boolean;
  through: boolean;
  cue: number;
  trim: number;
};

const initial: CaptureDefaults = {
  preferArmed: true,
  replace: false,
  crossfade: 4,
  backing: true,
  punch: false,
  bars: 0,
  monitor: false,
  through: false,
  cue: 0,
  trim: -12,
};
const key = 'xpectrum.audio-io.v1';

function restore(): CaptureDefaults | undefined {
  try {
    const { io, options } = JSON.parse(sessionStorage.getItem(key) ?? 'null') ?? {};
    if (
      !io ||
      !options ||
      typeof io.input !== 'string' ||
      typeof io.output !== 'string' ||
      !inputChoices(32).includes(io.inputMap) ||
      !Number.isInteger(io.outputPair) ||
      io.outputPair < 0 ||
      io.outputPair > 30 ||
      io.outputPair % 2 ||
      ![0, 44100, 48000, 88200, 96000].includes(io.rate) ||
      !['interactive', 'balanced', 'playback'].includes(io.latency) ||
      typeof io.compensate !== 'boolean' ||
      !Number.isFinite(io.offsetMs) ||
      Math.abs(io.offsetMs) > 500 ||
      !Object.entries(initial).every(([k, v]) => typeof options[k] === typeof v) ||
      ![0, 1, 2, 4].includes(options.bars) ||
      !(options.trim >= -48 && options.trim <= 0 && options.crossfade >= 0 && options.crossfade <= 100) ||
      !Number.isInteger(options.cue) ||
      options.cue < 0
    )
      return;
    // Never bring a live mic path back on a refresh. Loopback timing belongs
    // to the exact running route and is re-measured after a tab reload.
    setDevices({ ...io, loopback: undefined });
    return { ...options, monitor: false, through: false };
  } catch {
    // Private browsing and non-DOM hosts still get in-memory defaults.
    return;
  }
}

let saved = restore();
export const recordingConfigured = () => !!saved;
export const captureDefaults = () => saved ?? initial;
export function configureRecording(io: DeviceConfig, options: CaptureDefaults) {
  setDevices(io);
  saved = { ...options };
  try {
    sessionStorage.setItem(
      key,
      JSON.stringify({ io: { ...io, loopback: undefined }, options: { ...saved, monitor: false, through: false } }),
    );
  } catch {
    /* Storage is optional. */
  }
}

// Re-resolve armed lanes, routing and the punch window on every take.
// A saved preference never captures a clip ID, device permission or cursor.
export function capturePlan(
  project: Project,
  consoleMode: boolean,
  seconds: number,
  take: string,
  options = captureDefaults(),
  io = devices(),
): RecordOptions {
  const armed = consoleMode && options.preferArmed ? project.tracks.filter((t) => t.kind === 'audio' && t.armed) : [];
  const targets = armed.length
    ? armed.map((t) => ({
        name: t.name + ' · ' + take,
        lane: t.id,
        map: t.input === 'default' ? io.inputMap : t.input,
      }))
    : [{ name: take, map: io.inputMap }];
  const range = consoleMode && options.punch ? project.range : null;
  const backing = consoleMode && options.backing;
  return {
    targets,
    monitorMap: (targets[options.cue] ?? targets[0]).map,
    monitorLevel: options.monitor ? dbToGain(options.trim) : 0,
    through: options.monitor && backing && !!armed.length && options.through,
    origin: consoleMode ? (range?.start ?? seconds) : 0,
    length: range ? range.end - range.start : 0,
    backing,
    timed:
      !!options.bars ||
      (backing && (!!project.clips.length || project.click || project.tracks.some((t) => !!t.instrument))),
    bars: options.bars,
    bpm: project.bpm,
    tempo: project.tempo,
    beats: project.beats,
    replace: !!armed.length && options.replace,
    crossfade: options.crossfade / 1000,
  };
}
