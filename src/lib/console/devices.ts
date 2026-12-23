// Routing preferences belong to this tab. Never put device identifiers,
// microphone permission or input monitoring in a portable session.
export type DeviceConfig = {
  input: string;
  output: string;
  inputMap: string;
  outputPair: number;
  rate: number;
  latency: AudioContextLatencyCategory;
  compensate: boolean;
  offsetMs: number;
  loopback?: { frames: number; rate: number; label: string; timingKey?: string };
};
let config: DeviceConfig = {
  input: '',
  output: '',
  inputMap: 'auto',
  outputPair: 0,
  rate: 0,
  latency: 'interactive',
  compensate: true,
  offsetMs: 0,
};
export const devices = () => config;
export function setDevices(next: DeviceConfig) {
  if (next.output !== config.output || next.rate !== config.rate) knownRate = 0;
  config = { ...next };
}
export type RouteInfo = {
  rate: number;
  maxOutput: number;
  base?: number;
  output?: number;
  input?: number;
  inputs?: number;
  inputRate?: number;
  inputBits?: number;
  processing?: string[];
  label?: string;
  timingKey?: string;
};
let last: RouteInfo;
export const lastRoute = () => last;

// These observations describe the audio device's output queue. They
// cannot establish round-trip latency or tell us whether ADC data was lost.
type PlaybackStats = { averageLatency: number; underrunDuration: number; underrunEvents: number };
export function outputReport(ctx: AudioContext, latency: AudioContextLatencyCategory, recording: boolean) {
  try {
    const stats = (ctx as AudioContext & { playbackStats?: PlaybackStats }).playbackStats;
    if (!stats || !Number.isFinite(stats.underrunEvents) || ctx.currentTime <= 0) return;
    const { averageLatency, underrunDuration, underrunEvents } = stats;
    return {
      recording,
      latency,
      rate: ctx.sampleRate,
      average: Number.isFinite(averageLatency) && averageLatency > 0 ? averageLatency : undefined,
      duration: Number.isFinite(underrunDuration) && underrunDuration >= 0 ? underrunDuration : undefined,
      underruns: underrunEvents,
    };
  } catch {
    // Optional telemetry must never interfere with finishing a take.
    return;
  }
}

type RoutedContext = AudioContext & { setSinkId?: (id: string) => Promise<void>; sinkId?: string };
type Picker = MediaDevices & { selectAudioOutput?: () => Promise<MediaDeviceInfo> };
export const canSelectOutput = () => typeof AudioContext !== 'undefined' && 'setSinkId' in AudioContext.prototype;
export const outputPicker = () => (navigator.mediaDevices as Picker)?.selectAudioOutput?.bind(navigator.mediaDevices);
const owner = new WeakMap<AudioContext, DeviceConfig>();
let knownRate = 0;
export const consoleRate = () => config.rate || knownRate;
export const currentDevice = (ctx: AudioContext) => owner.get(ctx) === config;
export function createOutput(rate?: number, prefs = config) {
  const options: AudioContextOptions & { sinkId?: string } = { latencyHint: prefs.latency };
  if (rate) options.sampleRate = rate;
  if (prefs.output) {
    if (!canSelectOutput()) throw new Error('Output selection is unavailable. Choose System default in Audio I/O.');
    options.sinkId = prefs.output;
  }
  const ctx = new AudioContext(options);
  owner.set(ctx, prefs);
  if (prefs === config) knownRate = ctx.sampleRate;
  return ctx;
}

export function describe(ctx: AudioContext, track?: MediaStreamTrack): RouteInfo {
  const settings = track?.getSettings() as MediaTrackSettings & { latency?: number };
  const prefs = owner.get(ctx) ?? config;
  return (last = {
    rate: ctx.sampleRate,
    base: ctx.baseLatency,
    output: ctx.outputLatency,
    maxOutput: Math.max(2, ctx.destination.maxChannelCount || 0),
    ...(track && {
      inputs: settings?.channelCount,
      inputRate: settings?.sampleRate,
      inputBits: settings?.sampleSize,
      input: settings?.latency,
      label: track.label,
      // Two interfaces of the same model may have identical labels.
      // Keep this comparison local to the tab, never in a session file.
      timingKey: JSON.stringify([
        settings?.deviceId,
        settings?.groupId,
        settings?.sampleRate,
        (ctx as RoutedContext).sinkId ?? prefs.output,
        prefs.outputPair,
        prefs.latency,
        Math.round((ctx.baseLatency || 0) * ctx.sampleRate),
      ]),
      processing: [
        settings?.echoCancellation && 'echo cancellation',
        settings?.noiseSuppression && 'noise suppression',
        settings?.autoGainControl && 'automatic gain',
      ].filter(Boolean) as string[],
    }),
  });
}

// With no output device some engines leave resume() pending, including
// after successfully starting and suspending the context to prime a mix.
// Limit only device activation, never a permission request or a render.
export async function awaitAudioDevice(operation: Promise<unknown>) {
  let timer: ReturnType<typeof setTimeout>;
  try {
    await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('Audio output did not start. Check your device in Audio I/O and try again.')),
          8000,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function resumeOutput(ctx: RoutedContext) {
  const prefs = owner.get(ctx) ?? config;
  // Issue resume synchronously in the click. Never reroute a failed explicit
  // sink to speakers. Connect only after the permission and routing checks.
  const ready = ctx.resume();
  const sink = prefs.output && ctx.sinkId !== prefs.output ? ctx.setSinkId(prefs.output) : undefined;
  await awaitAudioDevice(Promise.all([ready, sink]));
  describe(ctx);
  if (prefs.outputPair + 2 > last.maxOutput) throw new Error('This output pair is unavailable. Check Audio I/O.');
}

export function connectHardware(source: AudioNode, ctx: AudioContext) {
  const pair = owner.get(ctx)?.outputPair ?? 0;
  if (!pair) {
    source.connect(ctx.destination);
    return;
  }
  if (pair + 2 > ctx.destination.maxChannelCount) throw new Error('This output pair is unavailable. Check Audio I/O.');
  ctx.destination.channelCount = pair + 2;
  ctx.destination.channelInterpretation = 'discrete';
  const split = ctx.createChannelSplitter(2),
    out = ctx.createChannelMerger(pair + 2);
  source.connect(split);
  split.connect(out, 0, pair);
  split.connect(out, 1, pair + 1);
  out.connect(ctx.destination);
}

export const inputLabel = (map: string) =>
  map === 'auto'
    ? 'Auto (1 or 2)'
    : map === 'default'
      ? 'Audio I/O'
      : map.includes(',')
        ? 'Stereo ' +
          map
            .split(',')
            .map((s) => Number(s) + 1)
            .join(' + ')
        : 'Mono ' + (Number(map) + 1);
export function inputChoices(count: number) {
  const n = Math.min(32, Math.max(2, count));
  const choices = ['auto'];
  for (let i = 0; i < n; i++) {
    choices.push(String(i));
    if (i % 2 === 0 && i + 1 < n) choices.push(i + ',' + (i + 1));
  }
  return choices;
}
export function inputChannels(map: string, available: number) {
  if (map === 'auto') return available > 1 ? [0, 1] : [0];
  const indices = map.split(',').map(Number);
  if (indices.some((i) => i >= available || !Number.isInteger(i) || i < 0))
    throw new Error(
      'Input ' +
        inputLabel(map) +
        ' is unavailable. The browser reports ' +
        available +
        ' channel' +
        (available === 1 ? '' : 's') +
        '.',
    );
  return indices;
}

export function constraints(prefs: DeviceConfig, maps = [prefs.inputMap]): MediaTrackConstraints {
  const count = maps.reduce(
    (n, map) => Math.max(n, ...map.split(',').map((v) => (v === 'auto' ? 2 : Number(v) + 1))),
    1,
  );
  return {
    ...(prefs.input ? { deviceId: { exact: prefs.input } } : {}),
    ...(prefs.rate ? { sampleRate: { ideal: prefs.rate } } : {}),
    ...(prefs.latency === 'interactive' ? { latency: { ideal: 0 } } : {}),
    channelCount: { ideal: count },
    sampleSize: { ideal: 24 },
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
  };
}

export function calibrated(prefs: DeviceConfig, info: RouteInfo) {
  const measured = prefs.loopback;
  return (
    !!measured && measured.label === info.label && measured.rate === info.rate && measured.timingKey === info.timingKey
  );
}

export function correction(prefs: DeviceConfig, info: RouteInfo, overdub: boolean) {
  const estimate = calibrated(prefs, info)
    ? prefs.loopback.frames
    : info.rate * ((info.base || 0) + (info.output || 0) + (info.input || 0));
  const samples = (overdub && prefs.compensate ? estimate : 0) + (info.rate * prefs.offsetMs) / 1000;
  return Math.sign(samples) * Math.round(Math.abs(samples)) || 0;
}

export function deviceError(error: unknown) {
  const name = (error as Error)?.name;
  if (name === 'NotAllowedError' || name === 'SecurityError')
    return 'Audio access was blocked. Allow the selected device in site settings and try again.';
  if (name === 'NotFoundError' || name === 'OverconstrainedError')
    return 'The requested device or format is unavailable. Try system defaults in Audio I/O.';
  if (name === 'NotReadableError' || name === 'AbortError')
    return 'The device is busy or disconnected. Check your interface and reconnect.';
  if (name === 'NotSupportedError')
    return 'The browser could not open this audio configuration. Try the default rate and output.';
  return (error as Error)?.message || 'The audio device could not start.';
}
