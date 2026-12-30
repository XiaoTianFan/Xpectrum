import { create } from 'zustand';
import workletUrl from './audio.worklet.ts?worker&url';
import { useAppStore } from '../../store';
import { claimAudioSession, releaseAudioSession, restoreAudioSession } from '../audioSession';
import { planChanges, transferChanges, samples, sessionPlan, neededMedia, type Plan } from './graph';
import { dbToGain, punchLane, newProject, type Library, type Project } from './model';
import { recorder, session, useConsole } from './session';
import { AutomationQueue } from './automationQueue';
import { AutomationClock } from './automationClock';
import { monitorProject } from './automationRecorder';
import { sharedPCM } from '../dsp/pcm';
import {
  connectHardware,
  constraints,
  awaitAudioDevice,
  createOutput,
  currentDevice,
  consoleRate,
  describe,
  deviceError,
  devices,
  inputChannels,
  outputReport,
  resumeOutput,
  type DeviceConfig,
  type RouteInfo,
} from './devices';
import { prepareAhead, prepareBank, transferBank } from './prepare';
import { stageMedia } from './bank';
import { stageWarps } from './warpAudio';
import { Recorder, processTakes, type PendingTake, type RecordOptions } from './takes';
import type { MeterEngine } from '../metering/engine';
import type { Bank, Planes } from './render';
import type { Event, Command } from './processor';
import { LivePeaks } from './peaks';
import { probe, roundTrip } from './latency';
import { shouldReturn } from '../pauseMode';
import { InstrumentAhead } from './instrumentAhead';
import { displaySample, subscribeSample } from './sampleScope';
import { displayRack, subscribeRack } from './rackMeter';
import type { MidiGesture } from './instrument';
import { maxTime } from './model';

// Fetch the self-contained worklet at idle without creating an audio
// context, requesting a device, or changing the operating system route.
let worklet: Blob | undefined;
export function warmConsole() {
  if (!import.meta.env.PROD) return;
  void fetch(workletUrl)
    .then(async (r) => {
      if (r.ok && r.headers.get('content-type')?.includes('javascript'))
        worklet = new Blob([await r.arrayBuffer()], { type: 'text/javascript' });
    })
    .catch(() => {});
}
async function register(engine: AudioWorklet) {
  if (worklet) {
    const url = URL.createObjectURL(worklet);
    try {
      await engine.addModule(url);
      return;
    } catch {
      // Some content policies only allow same-origin modules.
      worklet = undefined;
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  await engine.addModule(workletUrl);
}

export type Phase =
  | 'idle'
  | 'preparing'
  | 'playing'
  | 'paused'
  | 'checking'
  | 'ready'
  | 'recording'
  | 'stopping'
  | 'saving';
type State = {
  phase: Phase;
  midi: boolean;
  seconds: number;
  volume: number;
  rate: number;
  progress: number;
  error: string;
  info: RouteInfo | null;
  report?: ReturnType<typeof outputReport>;
  input: Float32Array;
  muted: boolean;
  recording: RecordOptions | null;
  monitoring: boolean;
  countdown: number;
  captured: number;
  recovery: PendingTake[];
};
export const useTransport = create<State>(() => ({
  phase: 'idle',
  midi: false,
  seconds: 0,
  volume: 0,
  rate: 0,
  progress: 0,
  error: '',
  info: null,
  input: new Float32Array(2),
  muted: false,
  recording: null,
  monitoring: false,
  countdown: 0,
  captured: 0,
  recovery: [],
}));
const set = useTransport.setState;
export const transport = useTransport.getState;
export const recordingPhase = (phase: Phase) => ['recording', 'stopping', 'saving'].includes(phase);
export const levels = new Map<string, { left: number; right: number; over: boolean }>();
export const recordingPeaks = new Map<string, LivePeaks[]>();
useConsole.subscribe((s, prev) => {
  // Dispatch to the active driver before component subscriptions have
  // to recalculate any visible meters, labels or automation paths.
  current?.change?.(s, prev);
  if (prev.library.size && !s.library.size) levels.clear();
  if (s.project.tracks === prev.project.tracks || levels.size <= s.project.tracks.length) return;
  const active = new Set(s.project.tracks.map((t) => t.id));
  for (const id of levels.keys()) if (!active.has(id)) levels.delete(id);
});
export const clearClips = (id: string) => {
  const v = levels.get(id);
  if (v) v.over = false;
};
let current: Driver;
let tap: { engine: MeterEngine; input?: string };
const tapSource = () => (tap?.input ? 'input/' + tap.input : session().listen);
export function listenToConsole(engine: MeterEngine, input?: string) {
  const listener = (tap = { engine, input });
  current?.setTap();
  return () => {
    if (tap === listener) {
      tap = undefined;
      current?.setTap();
    }
  };
}

function warn(message: string) {
  useAppStore.getState().setProcessingWarning(message);
}
function postTransfers(planes: Planes) {
  return planes.map((p) => p.buffer).filter((buffer): buffer is ArrayBuffer => buffer instanceof ArrayBuffer);
}
function silenceLevels() {
  for (const v of levels.values()) v.left = v.right = 0;
}
function stopMedia(stream?: MediaStream) {
  stream?.getTracks().forEach((t) => {
    t.onended = t.onmute = t.onunmute = null;
    t.stop();
  });
}
const EMPTY: Project = newProject();

// The pre-roll still plays the previous performance. Only suppress an
// armed lane inside the replacement window while laying down a new take.
const punched = new WeakMap<RecordOptions, { library: Library; source: Project['clips']; clips: Project['clips'] }>();
function backingProject(project: Project, library: Library, options?: RecordOptions) {
  if (!options) return project;
  if (!options.backing) return { ...EMPTY, bpm: project.bpm, tempo: project.tempo, beats: project.beats };
  if (!options.replace) return project;
  const cached = punched.get(options),
    source = project.clips;
  if (cached?.source === source && cached.library === library) return { ...project, clips: cached.clips };
  const end = options.length ? options.origin + options.length : Infinity;
  for (const { lane } of options.targets) {
    if (lane) project = punchLane(project, library, lane, options.origin, end);
  }
  punched.set(options, { library, source, clips: project.clips });
  return project;
}

class Driver {
  private detachSample?: () => void;
  private detachRack?: () => void;
  private midiSerial = 0;
  private queued: Extract<Command, { type: 'midi' }>[] = [];
  private landed = new Map<number, (time: number) => void>();
  private detachMeter?: () => void;
  private stopAhead?: () => void;
  private controller = new AbortController();
  private ctx: AudioContext;
  private node: AudioWorkletNode;
  private source: MediaStreamAudioSourceNode;
  private stream: MediaStream;
  private order: string[] = [];
  private bank: Bank;
  private plan: Plan;
  private recorder: Recorder;
  private takeWarning = '';
  private timer = 0;
  private standby = 0;
  private suspending?: Promise<void>;
  private updating = false;
  private pendingMix = false;
  private prefs: DeviceConfig;

  private info: RouteInfo;
  private disposed = false;
  private parked = false;
  private capturedInput = 0;
  private inputReady?: () => void;
  private graphReady?: () => void;
  private measured?: (input: Float32Array) => void;
  change?: (now: ReturnType<typeof session>, prev: ReturnType<typeof session>) => void;
  private controls?: AutomationQueue;
  private serial = 0;
  private playOrigin = 0;
  constructor(
    readonly capture: boolean,
    readonly midi = false,
    private readonly audition?: Project,
    private readonly quickCapture = false,
  ) {}

  private playable(plan: Plan): Plan {
    // An empty arrangement can record notes. The worklet keeps a stable
    // sample clock even as the take grows past the current end of audio.
    return this.midi ? { ...plan, loop: false, frames: samples(maxTime, plan.rate) } : plan;
  }
  note(track: string, event: MidiGesture, landed?: (time: number) => void) {
    if (this.disposed || this.capture || this.parked) return false;
    const preparing = transport().phase === 'preparing';
    if (transport().phase !== 'playing' && !(this.midi && preparing)) return false;
    const token = landed ? ++this.midiSerial : undefined;
    if (landed) this.landed.set(token, landed);
    const cmd: Extract<Command, { type: 'midi' }> = { type: 'midi', track, event, token };
    if (preparing) this.queued.push(cmd);
    else this.post(cmd);
    return true;
  }

  private readonly clock = new AutomationClock(sharedPCM);
  private startAutomation(frame: number) {
    if (this.capture || this.audition || this.midi) return;
    this.clock.reset(this.serial, frame, this.ctx.currentTime, this.ctx.sampleRate);
    recorder.begin(() => this.clock.read(this.plan, this.ctx.currentTime));
  }
  private post(cmd: Command, buffers: Transferable[] = []) {
    if (cmd.type === 'play' || cmd.type === 'pause' || cmd.type === 'resume' || cmd.type === 'seek')
      cmd.serial = ++this.serial;
    if (this.disposed || !this.node) return;
    if (cmd.type === 'load') {
      if (sharedPCM && !this.capture && !this.midi && !this.audition) {
        this.controls = new AutomationQueue();
        cmd.controls = this.controls.buffer;
      }
    } else if (this.controls) {
      if (
        cmd.type === 'mix' &&
        !cmd.additions &&
        !cmd.drop &&
        session().rolling &&
        this.controls.send(this.plan, cmd.plan)
      )
        return;
      this.controls.barrier();
    }
    this.node.port.postMessage(cmd, cmd.type === 'mix' ? transferChanges(cmd.plan, buffers) : buffers);
  }
  private reportOutput() {
    if (!this.ctx || (!this.plan && !this.recorder)) return;
    const report = outputReport(this.ctx, this.prefs.latency, this.capture);
    if (report) set({ report });
  }
  setTap() {
    if (!this.node || this.disposed) return;
    this.detachMeter?.();
    this.detachMeter = undefined;
    if (!tap) {
      this.post({ type: 'tap', channel: '' });
      return;
    }
    const input = tap.input && this.recorder ? inputChannels(tap.input, this.info.inputs) : undefined;
    const channel = tapSource();
    const feed = tap.engine.openFeed(() => this.setTap());
    // Roughly 21 ms per readout and two seconds of reserve. Allocate
    // outside the realtime thread, including for the MessagePort fallback.
    const size = Math.max(256, 2 ** Math.round(Math.log2(this.ctx.sampleRate / 47)));
    const pool = Array.from({ length: Math.ceil((2 * this.ctx.sampleRate) / size) }, () => [
      new Float32Array(size),
      new Float32Array(size),
    ]);
    const buffers = pool.flatMap(postTransfers);
    if (feed) {
      try {
        this.post({ type: 'tap', channel, input, pool, port: feed.port }, [...buffers, feed.port]);
        this.detachMeter = feed.close;
        return;
      } catch {
        feed.close();
        feed.port.close();
      }
    }
    this.post({ type: 'tap', channel, input, pool }, buffers);
  }
  volume(db: number) {
    this.post({ type: 'volume', level: dbToGain(db) });
  }
  monitor(level: number, map: string) {
    if (!this.capture || !this.info) return;
    this.post({ type: 'monitor', level, inputs: inputChannels(map, this.info.inputs ?? 2) });
  }

  async calibrate(map: string) {
    if (this.disposed || !this.capture || transport().phase !== 'ready' || this.measured)
      throw new Error('Check input first.');
    const { rate, label, inputs } = this.info;
    const channel = inputChannels(map, inputs)[0];
    const signal = this.controller.signal;
    const test = probe(rate);
    const input = new Float32Array(test.frames);
    let timer: number;
    let abort: () => void;
    const data = await new Promise<Float32Array>((resolve, reject) => {
      this.measured = resolve;
      abort = () => reject(new Error('The loopback test was interrupted.'));
      timer = window.setTimeout(abort, 5000);
      signal.addEventListener('abort', abort, { once: true });
      this.post({ type: 'calibrate', probe: test, input, channel }, [input.buffer, test.signal.buffer]);
    }).finally(() => {
      this.measured = undefined;
      signal.removeEventListener('abort', abort);
      clearTimeout(timer);
    });
    signal.throwIfAborted();
    return { rate, label, timingKey: this.info.timingKey, frames: roundTrip(rate, data) };
  }

  release = (nextPhase: 'idle' | 'saving' = 'idle') => {
    if (this.disposed) return;
    this.disposed = true;
    if (current === this) recorder.finish();
    this.reportOutput();
    this.controller.abort();
    this.change = undefined;
    this.stopAhead?.();
    this.detachMeter?.();
    this.detachRack?.();
    this.detachSample?.();
    this.landed.clear();
    this.queued.length = 0;
    window.clearTimeout(this.timer);
    window.clearTimeout(this.standby);
    stopMedia(this.stream);
    if (this.node) {
      this.node.onprocessorerror = null;
      this.node.port.onmessage = null;
      this.node.port.close();
      this.node.disconnect();
    }
    this.source?.disconnect();
    if (this.ctx) {
      this.ctx.onstatechange = null;
      if (this.ctx.state !== 'closed') void this.ctx.close().then(restoreAudioSession, restoreAudioSession);
    }
    this.bank = null;
    releaseAudioSession(this.interrupt);
    if (current === this) {
      current = undefined;
      silenceLevels();
      recordingPeaks.clear();
      set({
        phase: nextPhase,
        midi: false,
        recording: null,
        monitoring: false,
        captured: 0,
        countdown: 0,
        input: new Float32Array(2),
        muted: false,
        progress: 0,
      });
    }
  };

  interrupt = () => {
    if (this.recorder) {
      this.takeWarning = 'Recording interrupted. The captured audio was kept.';
      void this.save();
    } else this.release();
  };

  fail = (e: unknown) => {
    if (this.disposed) return;
    const message = deviceError(e);
    if (this.recorder) {
      this.takeWarning = message;
      void this.save();
    } else {
      this.release();
      set({ error: message });
      if (!this.capture || this.quickCapture) warn(message);
    }
  };

  private async openInput(maps: string[]) {
    if (!navigator.mediaDevices?.getUserMedia)
      throw new Error('Recording requires HTTPS and a browser with microphone access.');
    const stream = await navigator.mediaDevices.getUserMedia({ audio: constraints(this.prefs, maps), video: false });
    if (this.disposed) {
      stopMedia(stream);
      restoreAudioSession();
      return;
    }
    this.stream = stream;
    const input = stream.getAudioTracks()[0];
    if (!input || input.readyState !== 'live') throw new Error('The selected input is unavailable.');
    input.onended = () => {
      if (this.recorder) this.stop('Input disconnected. The captured audio was kept.');
      else this.fail(new Error('Input disconnected. Check Audio I/O.'));
    };
    input.onmute = input.onunmute = () => set({ muted: input.muted });
    set({ muted: input.muted });
  }

  // Track settings can omit channelCount, especially on Safari. Wait for
  // the actual worklet channel layout before allocating take buffers. A
  // checked input remains ready, so Record needs no second connection.
  private waitForInput() {
    if (this.capturedInput) return Promise.resolve();
    const { signal } = this.controller;
    return new Promise<void>((resolve, reject) => {
      const finish = () => {
        clearTimeout(timer);
        this.inputReady = undefined;
        signal.removeEventListener('abort', finish);
        resolve();
      };
      const timer = setTimeout(() => {
        reject(new Error('No audio arrived from the input. Check Audio I/O or reconnect the interface.'));
        finish();
      }, 5000);
      this.inputReady = finish;
      signal.addEventListener('abort', finish, { once: true });
    });
  }

  // A suspended or newly opened output can advertise zero device
  // latency. Read it again on the running graph after real input arrived,
  // preserving the channel count actually delivered by the worklet.
  private refreshRoute() {
    const next = describe(this.ctx, this.stream.getAudioTracks()[0]);
    if (this.capturedInput) next.inputs = this.capturedInput;
    this.info = next;
    set({ info: next });
  }

  async start(prefs: DeviceConfig, options?: RecordOptions, monitor = 0, maps?: string[]) {
    this.prefs = prefs;

    set({ phase: this.capture ? 'checking' : 'preparing', midi: this.midi, progress: 0, error: '', info: null });
    warn(null);
    claimAudioSession(this.capture ? 'capture' : 'playback', this.interrupt);
    try {
      const ctx = (this.ctx = createOutput(prefs.rate, prefs));
      if (!ctx.audioWorklet) throw new Error('This browser needs AudioWorklet support on a secure connection.');
      if (ctx.sampleRate < 8000 || ctx.sampleRate > 96000)
        throw new Error('Choose a rate between 8 and 96 kHz in Audio I/O.');
      // Device activation happens inside the original user gesture. No
      // microphone permission is requested on load, open, or normal Play.
      const { tracks, clips } = session().project;
      const prime =
        (!this.capture || options?.backing) &&
        (tracks.length >= 12 || clips.length >= 512 || tracks.some((t) => t.instrument));
      const ready = resumeOutput(ctx);
      const suspended = prime ? awaitAudioDevice(ctx.suspend().catch(() => {})) : undefined;
      const [, , , mix] = await Promise.all([
        ready,
        register(ctx.audioWorklet),
        this.capture ? this.openInput(maps ?? options?.targets.map((t) => t.map) ?? [prefs.inputMap]) : undefined,
        options || !this.capture ? this.prepare(options) : undefined,
        suspended,
      ]);
      if (this.disposed) return;
      const input = this.stream?.getAudioTracks()[0];
      const info = (this.info = describe(ctx, input));
      set({ rate: ctx.sampleRate, info });
      const node = (this.node = new AudioWorkletNode(ctx, 'xpectrum-console', {
        numberOfInputs: this.capture ? 1 : 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        channelCountMode: 'max',
        channelInterpretation: 'discrete',
      }));
      node.port.onmessage = ({ data }: { data: Event }) => this.onmessage(data);
      node.onprocessorerror = () => this.fail(new Error('The audio processor stopped. Check your audio device.'));
      if (input) {
        this.source = ctx.createMediaStreamSource(new MediaStream([input]));
        this.source.connect(node);
      }
      this.volume(transport().volume);
      connectHardware(node, ctx);
      this.detachSample = subscribeSample((track) => this.post({ type: 'sampleView', track }));
      this.detachRack = subscribeRack((target) => this.post({ type: 'inspect', target }));
      this.setTap();
      if (prime && ctx.state === 'suspended') {
        // A large backing mix must be ready before the first monitored
        // sample. An already checked input always stays live.
        if (session().library !== mix.library) return this.release();
        this.install(mix, options ? samples(options.origin, mix.plan.rate) : this.firstFrame(mix.plan));
        await this.primed();
        if (this.disposed) return;
        await awaitAudioDevice(ctx.resume());
        if (this.disposed) return;
      }
      if (input) {
        await this.waitForInput();
        if (this.disposed) return;
        this.refreshRoute();
        const map = options?.monitorMap ?? maps?.[0] ?? prefs.inputMap;
        this.monitor(options?.through ? 0 : monitor, map);
        if (!options) {
          set({ phase: 'ready' });
          return;
        }
      }
      await this.activate(mix, options);
    } catch (e) {
      this.fail(e);
    }
  }

  async recordChecked(prefs: DeviceConfig, options: RecordOptions, monitor: number) {
    if (this.disposed || !this.info) return;
    set({ phase: 'checking', error: '' });
    this.prefs = prefs;
    try {
      this.refreshRoute();
      this.monitor(options.through ? 0 : monitor, options.monitorMap);
      await this.activate(await this.prepare(options), options);
    } catch (e) {
      this.fail(e);
    }
  }

  private async prepare(options?: RecordOptions) {
    const { signal } = this.controller;
    const { library, project } = session();
    const backing = !this.capture || options.backing;
    const p = this.audition ?? backingProject(project, library, options);
    const plan = this.playable(sessionPlan(p, library, this.ctx.sampleRate));
    const bank = await prepareBank(plan, library, signal, (progress) => {
      if (!this.disposed && progress < 1) set({ progress });
    });
    return { plan, bank, project, library, backing };
  }
  // Some hosts defer worklet messages until resume. Never require an
  // acknowledgement from a suspended device to start its output.
  private async primed() {
    const { signal } = this.controller;
    return new Promise<void>((resolve) => {
      const finish = () => {
        window.clearTimeout(timer);
        signal.removeEventListener('abort', finish);
        this.graphReady = undefined;
        resolve();
      };
      const timer = window.setTimeout(finish, 180);
      this.graphReady = finish;
      signal.addEventListener('abort', finish, { once: true });
    });
  }
  private install({ plan, bank }: Awaited<ReturnType<Driver['prepare']>>, prime?: number) {
    this.plan = plan;
    this.bank = bank;
    this.stopAhead = prepareAhead(bank, plan.rate);
    this.post({ type: 'load', plan, bank, prime }, transferBank(bank));
  }
  private async activate(mix: Awaited<ReturnType<Driver['prepare']>>, options?: RecordOptions) {
    if (this.disposed) return;
    const { plan, project, library, backing } = mix;
    if (session().library !== library) return this.release();
    if (!this.plan) this.install(mix);
    if (options) {
      const recorder = (this.recorder = new Recorder(options, this.info, this.prefs));
      const pool = recorder.reserve();
      this.post({ type: 'take', take: recorder.take, pool }, pool.flatMap(postTransfers));
      this.monitor(options.monitorLevel, options.monitorMap);
      recordingPeaks.clear();
      options.targets.forEach(({ lane }, i) =>
        recordingPeaks.set(
          lane ?? '',
          recorder.routes[i].map(() => new LivePeaks()),
        ),
      );
      useAppStore.getState().setIsProcessing(true);
      set({
        phase: 'recording',
        progress: 0,
        recording: options,
        monitoring: options.monitorLevel > 0,
        countdown: recorder.take.lead / this.info.rate,
        captured: 0,
        seconds: options.origin,
      });
    } else this.playPlan(plan);
    this.change = (now, prev) => {
      if (this.disposed) return;
      if (now.library !== prev.library) {
        this.interrupt();
        return;
      }
      if (this.audition) return;
      if (monitorProject(now) === monitorProject(prev) || !backing) return;
      // While stopped, coalesce every control edit into the revision
      // sent at the next Play. Changing actual media still releases I/O.
      if (this.parked) return;
      // Send the control change in this event, before React paints. A
      // background tab can go seconds without a frame. If new media is
      // still being prepared, update() coalesces to the latest revision.
      void this.update().catch(this.fail);
    };
    if (!this.audition && backing && (monitorProject(session()) !== project || session().library !== library))
      await this.update();
  }

  private async update() {
    if (this.updating) {
      this.pendingMix = true;
      return;
    }
    this.updating = true;
    try {
      do {
        this.pendingMix = false;
        const { library } = session();
        const project = monitorProject(session());
        const plan = this.playable(
          sessionPlan(backingProject(project, library, transport().recording), library, this.ctx.sampleRate),
        );
        if (plan === this.plan) continue;
        const delta = planChanges(plan, this.plan);
        let additions: Bank;
        if ([...neededMedia(delta)].some((id) => !this.bank.has(id))) {
          additions = await prepareBank(plan, library, this.controller.signal, () => {}, this.bank);
          if (this.disposed) return;
          if (this.pendingMix && monitorProject(session()) !== project) continue;
          for (const [id, value] of additions) this.bank.set(id, value);
        }
        let drop: number[];
        if (delta.channels.some((c) => c.voices) || delta.order) {
          const needed = neededMedia(plan);
          for (const id of this.bank.keys())
            if (id < 0 && !needed.has(id)) {
              (drop ??= []).push(id);
              this.bank.delete(id);
            }
        }
        // Turning on a loop behind the cursor is a seek, not a series of
        // played laps. Cut the pass on the old clock before moving into it.
        const jump =
          plan.loop &&
          (!this.plan.loop || this.plan.end !== plan.end) &&
          session().monitor &&
          this.clock.read(this.plan, this.ctx.currentTime).time * plan.rate >= plan.end;
        this.post({ type: 'mix', plan: delta, additions, drop }, additions ? transferBank(additions) : []);
        if (jump) {
          recorder.seek(() => {
            this.plan = plan;
            this.post({ type: 'seek', frame: plan.start, playing: true });
            this.clock.reset(this.serial, plan.start, this.ctx.currentTime, plan.rate);
          });
        } else this.plan = plan;
      } while (this.pendingMix && !this.disposed);
    } finally {
      this.updating = false;
    }
  }

  private firstFrame(plan: Plan) {
    let frame = samples(transport().seconds, plan.rate);
    if (plan.loop && (frame >= plan.end || frame < plan.start)) frame = plan.start;
    else if (frame >= plan.frames) frame = 0;
    return frame;
  }
  private playPlan(plan: Plan) {
    const frame = this.firstFrame(plan);
    this.playOrigin = frame;
    const transfers: Transferable[] = [];
    const prepared = this.midi || this.capture ? undefined : parts.take(plan, frame, transfers);
    this.post(
      { type: 'play', frame, prepared, cursor: this.audition || this.midi ? undefined : this.clock.cursor },
      transfers,
    );
    this.startAutomation(frame);
    for (const cmd of this.queued) this.post(cmd);
    this.queued.length = 0;
    set({ phase: 'playing', progress: 0, seconds: frame / plan.rate });
  }
  // Stop audio in the processor immediately. Let a quick replay reuse
  // the device. In particular, WebKit can leave currentTime frozen on
  // a "running" context if suspend and resume race each other.
  private restOutput() {
    if (this.standby || this.suspending || this.ctx.state === 'suspended') return;
    this.standby = window.setTimeout(() => {
      this.standby = 0;
      if (this.disposed || (!this.parked && transport().phase !== 'paused')) return;
      this.suspending = awaitAudioDevice(this.ctx.suspend());
      this.suspending.then(() => {
        this.suspending = undefined;
      }, this.fail);
    }, 500);
  }

  private async wakeOutput() {
    window.clearTimeout(this.standby);
    this.standby = 0;
    // Only a start in the middle of an actual device suspension waits.
    // Otherwise the resume call stays in the original user gesture.
    if (this.suspending) await this.suspending;
    if (!this.disposed && !this.parked && this.ctx.state !== 'running') await resumeOutput(this.ctx);
  }

  // Stop rewinds. Keep a playback-only graph suspended briefly for a
  // repeat take. Other modes, device changes, media changes and pagehide
  // dispose it immediately. A microphone is never parked.
  rewind() {
    if (this.parked) return true;
    if (this.capture || this.midi || !this.plan || this.updating || !['playing', 'paused'].includes(transport().phase))
      return false;
    this.parked = true;
    this.clock.hold();
    recorder.finish();
    this.reportOutput();
    this.post({ type: 'pause' });
    set({ phase: 'idle' });
    silenceLevels();
    this.restOutput();
    releaseAudioSession(this.interrupt);
    this.timer = window.setTimeout(() => this.release(), 15000);
    return true;
  }
  restart() {
    if (!this.parked || !currentDevice(this.ctx) || this.ctx.state === 'closed') return false;
    const { project, library } = session();
    const plan = sessionPlan(project, library, this.ctx.sampleRate);
    if (plan !== this.plan) {
      const delta = planChanges(plan, this.plan);
      for (const id of neededMedia(delta)) if (!this.bank.has(id)) return false;
      this.post({ type: 'mix', plan: delta });
      this.plan = plan;
    }
    this.parked = false;
    window.clearTimeout(this.timer);
    this.timer = 0;
    claimAudioSession('playback', this.interrupt);
    set({ phase: 'preparing' });
    void this.wakeOutput()
      .then(() => {
        if (!this.disposed) this.playPlan(this.plan);
      })
      .catch(this.fail);
    return true;
  }
  async resume() {
    try {
      set({ phase: 'preparing' });
      await this.wakeOutput();
      if (!this.disposed && !this.parked) {
        this.playOrigin = this.firstFrame(this.plan);
        this.post({ type: 'resume' });
        this.startAutomation(this.playOrigin);
        set({ phase: 'playing' });
      }
    } catch (e) {
      this.fail(e);
    }
  }
  pause() {
    this.clock.hold();
    recorder.finish();
    if (this.midi) {
      const origin = this.playOrigin / this.ctx.sampleRate;
      this.release();
      if (shouldReturn()) seek(origin);
      return;
    }
    this.reportOutput();
    if (shouldReturn() && this.plan && !this.capture) {
      // Seek and pause under one serial. A late worklet clock cannot
      // overwrite the returned cursor, including at the end of the song.
      const frame = Math.min(this.playOrigin, this.plan.frames);
      this.post({ type: 'seek', frame, playing: false });
      set({ phase: 'paused', seconds: frame / this.plan.rate });
    } else {
      this.post({ type: 'pause' });
      set({ phase: 'paused' });
    }
    silenceLevels();
    this.restOutput();
  }
  seek(seconds: number) {
    if (this.parked) return;
    const playing = transport().phase === 'playing';
    const frame = samples(seconds, this.ctx.sampleRate);
    recorder.seek(() => {
      this.post({ type: 'seek', frame, playing });
      if (playing) this.clock.reset(this.serial, frame, this.ctx.currentTime, this.ctx.sampleRate);
    });
  }

  stop(warning = '') {
    if (!this.recorder) {
      this.release();
      return;
    }
    if (this.timer) return;
    this.takeWarning = warning;
    set({ phase: 'stopping' });
    this.post({ type: 'finish' });
    this.timer = window.setTimeout(() => {
      this.takeWarning ||= 'The input stopped responding. The last incomplete block may be missing.';
      void this.save();
    }, 1500);
  }
  discard() {
    this.recorder = null;
    this.release();
    useAppStore.getState().setIsProcessing(false);
  }
  private async save() {
    if (this.disposed || !this.recorder) return;
    const takes = this.recorder.result();
    // Never expose an idle transport between the final input block and
    // committing the new documents. Return Meters and release I/O together.
    this.release('saving');
    try {
      if (!takes.length)
        throw new Error(this.takeWarning || 'No samples captured. Start after the count-in and check your input.');
      const imports = await processTakes(takes, (progress) => set({ progress }));
      useAppStore.getState().openFiles(imports);
      set({ seconds: takes[0].time, error: '' });
      if (this.takeWarning) warn(this.takeWarning);
    } catch (e) {
      const message = (e as Error).message || 'The recording could not be opened.';
      set({ error: message, recovery: [...transport().recovery, ...takes] });
      warn(message);
    } finally {
      set({ phase: 'idle', progress: 0 });
      useAppStore.getState().setIsProcessing(false);
    }
  }

  private onmessage(data: Event) {
    if (this.disposed) return;
    switch (data.type) {
      case 'midi':
        this.landed.get(data.token)?.(data.frame / this.ctx.sampleRate);
        this.landed.delete(data.token);
        break;
      case 'loaded':
        this.order = data.order;
        this.graphReady?.();
        break;
      case 'latency':
        this.measured?.(data.input);
        break;
      case 'clock': {
        if (this.parked || data.serial !== this.serial) break;
        if (data.playing && session().rolling) {
          this.clock.report(data, this.ctx.currentTime, this.ctx.sampleRate);
          recorder.tick();
        }
        if (data.sample) displaySample(data.sample);
        if (data.scope) displayRack(data.scope);
        const rate = this.ctx.sampleRate;
        if (this.capture && data.channels && data.channels !== this.capturedInput) {
          this.capturedInput = data.channels;
          if (data.channels !== this.info.inputs) {
            this.info = { ...this.info, inputs: data.channels };
            set({ info: this.info });
          }
          this.inputReady?.();
        }
        for (let i = 0; i < this.order.length; i++) {
          const id = this.order[i],
            v = levels.get(id) ?? { left: 0, right: 0, over: false };
          v.left = data.peaks[2 * i];
          v.right = data.peaks[2 * i + 1];
          if (v.left > 1 || v.right > 1) v.over = true;
          levels.set(id, v);
        }
        const status = transport();
        if (this.recorder && status.recording && data.captured > Math.round(status.captured * rate)) {
          const { targets } = status.recording;
          for (let i = 0; i < targets.length; i++) {
            const lane = targets[i].lane ?? '';
            const [a, b = a] = this.recorder.routes[i];
            const left = data.recordPeaks[a],
              right = data.recordPeaks[b];
            const peaks = recordingPeaks.get(lane);
            peaks[0].add(left);
            peaks[1]?.add(right);
            if (lane) levels.set(lane, { left, right, over: Math.max(left, right) >= 1 || !!levels.get(lane)?.over });
          }
        }
        set({
          ...((data.playing && (status.phase === 'playing' || status.phase === 'recording')) ||
          (!data.playing && !this.capture && status.phase === 'paused')
            ? { seconds: Math.max(0, data.position / rate) }
            : {}),
          ...(this.capture
            ? {
                input: data.input,
                captured: data.captured / rate,
                countdown: Math.max(0, ((this.recorder?.take.lead ?? 0) - data.elapsed) / rate),
              }
            : {}),
        });
        break;
      }
      case 'tap': {
        const size = data.block[0].length;
        const recycle = (block: Planes) => {
          if (this.disposed) return;
          if (!block.length) block = [new Float32Array(size), new Float32Array(size)];
          if (block.length === 2) this.post({ type: 'recycle', block }, postTransfers(block));
        };
        if (tap && data.channel === tapSource())
          tap.engine.acceptPooled(data.block, this.ctx.sampleRate, recycle, data.end);
        else recycle(data.block);
        break;
      }
      case 'meterGap':
        tap?.engine.reset();
        warn('Meters fell behind and restarted. This does not affect the recorded audio.');
        break;
      case 'page':
        if (this.recorder) {
          this.recorder.write(data.page, data.length);
          try {
            const page = this.recorder.page();
            if (page) this.post({ type: 'spare', page }, postTransfers(page));
          } catch {
            this.stop('Insufficient memory to continue recording.');
          }
        }
        break;
      case 'end':
        if (data.serial !== this.serial || transport().phase !== 'playing') break;
        set({ seconds: data.position / this.ctx.sampleRate });
        this.pause();
        break;
      case 'finished':
        this.takeWarning ||= data.warning;
        void this.save();
        break;
      case 'error':
        this.fail(new Error(data.message));
        break;
    }
  }
}

const parts = new InstrumentAhead();
export function stageInstruments() {
  if (!globalThis.Worker) return;
  let timer: number;
  function schedule() {
    window.clearTimeout(timer);
    parts.cancel();
    if (document.hidden || transport().phase !== 'idle') return;
    timer = window.setTimeout(() => {
      const { project, library } = session();
      if (!project.tracks.some((t) => t.instrument && !t.instrument.sampler)) {
        parts.cancel(true);
        return;
      }
      const rate = consoleRate();
      const compact = (navigator as Navigator & { deviceMemory?: number }).deviceMemory <= 4;
      try {
        parts.warm(
          sessionPlan(project, library, rate || 48000),
          compact ? 1024 * 1024 : undefined,
          rate ? undefined : 44100,
        );
      } catch {
        parts.cancel(true);
      }
    }, 540);
  }
  const stopProject = useConsole.subscribe((s, o) => {
    if (
      s.project.tracks !== o.project.tracks ||
      s.project.bpm !== o.project.bpm ||
      s.project.tempo !== o.project.tempo ||
      s.project.beats !== o.project.beats
    )
      schedule();
  });
  const stopTransport = useTransport.subscribe((s, o) => {
    if (s.phase !== o.phase) schedule();
  });
  document.addEventListener('visibilitychange', schedule);
  schedule();
  return () => {
    document.removeEventListener('visibilitychange', schedule);
    window.clearTimeout(timer);
    parts.cancel(true);
    stopProject();
    stopTransport();
  };
}
export function stageConsole() {
  const { project, library } = session();
  if (!library.size || current) return;
  const plan = sessionPlan(project, library, 48000);
  const busy = () => !!current || library !== session().library;
  const clear = stageMedia(plan, library, busy);
  const cancel = stageWarps(plan, library, () => busy() || project.clips !== session().project.clips);
  return () => {
    clear();
    cancel?.();
  };
}

export function playInstrument(trackId: string, event: MidiGesture, landed?: (seconds: number) => void): boolean {
  return !!current?.note(trackId, event, landed);
}
export function beginMidiTake() {
  if (useAppStore.getState().isProcessing || current?.capture || transport().midi) return;
  current?.release();
  current = new Driver(false, true);
  void current.start(devices());
}
export function toggleConsole() {
  if (useAppStore.getState().isProcessing || (!session().duration && !transport().midi)) return;
  const { phase } = transport();
  if (phase === 'playing') current?.pause();
  else if (phase === 'paused' && current) void current.resume();
  else if (phase === 'preparing') current?.release();
  else if (phase === 'idle') {
    if (current?.restart()) return;
    current?.release();
    current = new Driver(false);
    void current.start(devices());
  }
}
// A transient Match audition goes through the normal playback graph, but
// never publishes its speculative clip edits to Session, autosave or undo.
export function auditionConsole(project: Project, at: number) {
  if (useAppStore.getState().isProcessing || recordingPhase(transport().phase) || transport().midi) return;
  current?.release();
  seek(at);
  current = new Driver(false, false, project);
  void current.start(devices());
}
export function seek(seconds: number) {
  if (recordingPhase(transport().phase) || transport().midi) return;
  const position = Math.max(0, seconds);
  set({ seconds: position });
  current?.seek(position);
}
export function stopConsole(reset = false) {
  if (transport().phase === 'saving') return;
  if (!reset || !current?.rewind()) current?.stop();
  if (reset && !recordingPhase(transport().phase))
    seek(session().project.loop ? (session().project.range?.start ?? 0) : 0);
}
export function setVolume(db: number) {
  set({ volume: db });
  current?.volume(db);
}
export function checkInput(
  prefs: DeviceConfig,
  monitor: number,
  options?: RecordOptions,
  maps?: string[],
  quick = false,
) {
  if (useAppStore.getState().isProcessing) return;
  if (options && current?.capture && transport().phase === 'ready') {
    void current.recordChecked(prefs, options, monitor);
    return;
  }
  current?.release();
  current = new Driver(true, false, undefined, quick);
  void current.start(prefs, options, monitor, maps);
}
export function monitorInput(level: number, map: string) {
  try {
    current?.monitor(level, map);
  } catch (e) {
    set({ error: deviceError(e) });
  }
}
export function toggleMonitoring() {
  const { recording, monitoring, phase } = transport();
  if (phase !== 'recording' || !recording?.monitorLevel) return;
  monitorInput(monitoring ? 0 : recording.monitorLevel, recording.monitorMap);
  set({ monitoring: !monitoring });
}
export function measureLoopback(map: string) {
  return current.calibrate(map);
}
export function discardTake() {
  if (transport().phase === 'recording') current?.discard();
}
export function closeCheck() {
  if (['checking', 'ready'].includes(transport().phase)) current?.release();
}
export function mixRate() {
  return devices().rate || transport().rate || session().library.values().next().value?.buffer.sampleRate || 48000;
}
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => current?.interrupt());
  window.addEventListener('beforeunload', (e) => {
    if (
      transport().midi ||
      recordingPhase(transport().phase) ||
      session().monitor ||
      session().dirty ||
      transport().recovery.length
    ) {
      e.preventDefault();
      e.returnValue = true;
    }
  });
}
