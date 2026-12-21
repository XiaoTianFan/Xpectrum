import { create } from 'zustand';
import workletUrl from './audio.worklet.ts?worker&url';
import { useAppStore } from '../../store';
import { claimAudioSession, releaseAudioSession, restoreAudioSession } from '../audioSession';
import { planChanges, sessionPlan, neededMedia, type Plan } from './graph';
import { dbToGain, punchLane, newProject, type Library, type Project } from './model';
import { session, useConsole } from './session';
import {
  connectHardware,
  constraints,
  createOutput,
  describe,
  deviceError,
  devices,
  inputChannels,
  resumeOutput,
  type DeviceConfig,
  type RouteInfo,
} from './devices';
import { prepareBank, transferBank } from './prepare';
import { Recorder, processTakes, type PendingTake, type RecordOptions } from './takes';
import type { Bank, Planes } from './render';
import type { Event, Command } from './processor';
import { LivePeaks } from './peaks';
import { probe, roundTrip } from './latency';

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
  seconds: number;
  volume: number;
  rate: number;
  progress: number;
  error: string;
  info: RouteInfo | null;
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
export const recordingPeaks = new Map<string, LivePeaks>();
useConsole.subscribe((s, prev) => {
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
type Tap = (samples: Planes, rate: number, release: (samples: Planes) => void) => void;
let tap: { callback: Tap; input?: string };
const tapSource = () => (tap?.input ? 'input/' + tap.input : session().listen);
export function listenToConsole(callback: Tap, input?: string) {
  tap = { callback, input };
  current?.setTap();
  return () => {
    if (tap?.callback === callback) {
      tap = undefined;
      current?.setTap();
    }
  };
}

function warn(message: string) {
  useAppStore.getState().setProcessingWarning(message);
}
function postTransfers(planes: Planes) {
  return planes.map((p) => p.buffer as ArrayBuffer);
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
function backingProject(project: Project, library: Library, options?: RecordOptions) {
  if (!options) return project;
  if (!options.backing) return { ...EMPTY, bpm: project.bpm, beats: project.beats };
  if (!options.replace) return project;
  const end = options.length ? options.origin + options.length : Infinity;
  for (const { lane } of options.targets) {
    if (lane) project = punchLane(project, library, lane, options.origin, end);
  }
  return project;
}

class Driver {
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
  private renderFrame = 0;
  private updating = false;
  private pendingMix = false;
  private prefs: DeviceConfig;

  private info: RouteInfo;
  private disposed = false;
  private capturedInput = 0;
  private inputReady?: () => void;
  private measured?: (input: Float32Array) => void;
  private change: () => void;
  constructor(readonly capture: boolean) {}

  private post(cmd: Command, buffers: Transferable[] = []) {
    if (!this.disposed) this.node?.port.postMessage(cmd, buffers);
  }
  setTap() {
    const input = tap?.input && this.recorder ? inputChannels(tap.input, this.info.inputs) : undefined;
    this.post({ type: 'tap', channel: tap ? tapSource() : '', input });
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
    return { rate, label, frames: roundTrip(rate, data) };
  }

  release = (nextPhase: 'idle' | 'saving' = 'idle') => {
    if (this.disposed) return;
    this.disposed = true;
    this.controller.abort();
    this.change?.();
    window.clearTimeout(this.timer);
    window.cancelAnimationFrame(this.renderFrame);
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
      if (!this.capture) warn(message);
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

  async start(prefs: DeviceConfig, options?: RecordOptions, monitor = 0, maps?: string[]) {
    this.prefs = prefs;

    set({ phase: this.capture ? 'checking' : 'preparing', progress: 0, error: '', info: null });
    warn(null);
    claimAudioSession(this.capture ? 'capture' : 'playback', this.interrupt);
    try {
      const ctx = (this.ctx = createOutput(prefs.rate, prefs));
      if (!ctx.audioWorklet) throw new Error('This browser needs AudioWorklet support on a secure connection.');
      // Device activation happens inside the original user gesture. No
      // microphone permission is requested on load, open, or normal Play.
      await Promise.all([
        resumeOutput(ctx),
        ctx.audioWorklet.addModule(workletUrl),
        this.capture ? this.openInput(maps ?? options?.targets.map((t) => t.map) ?? [prefs.inputMap]) : undefined,
      ]);
      if (this.disposed) return;
      const input = this.stream?.getAudioTracks()[0];
      const info = (this.info = describe(ctx, input));
      if (info.rate < 8000 || info.rate > 96000) throw new Error('Choose a rate between 8 and 96 kHz in Audio I/O.');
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
      this.setTap();
      if (input) {
        await this.waitForInput();
        if (this.disposed) return;
        const map = options?.monitorMap ?? maps?.[0] ?? prefs.inputMap;
        this.monitor(options?.through ? 0 : monitor, map);
        if (!options) {
          set({ phase: 'ready' });
          return;
        }
      }
      await this.prepare(options);
    } catch (e) {
      this.fail(e);
    }
  }

  async recordChecked(prefs: DeviceConfig, options: RecordOptions, monitor: number) {
    if (this.disposed || !this.info) return;
    set({ phase: 'checking', error: '' });
    this.prefs = prefs;
    try {
      this.monitor(options.through ? 0 : monitor, options.monitorMap);
      await this.prepare(options);
    } catch (e) {
      this.fail(e);
    }
  }

  private async prepare(options?: RecordOptions) {
    const { signal } = this.controller;
    const { library, project } = session();
    const backing = !this.capture || options.backing;
    const p = backingProject(project, library, options);
    const plan = sessionPlan(p, library, this.ctx.sampleRate);
    const bank = (this.bank = await prepareBank(plan, library, signal, (progress) => set({ progress })));
    if (this.disposed) return;
    this.plan = plan;
    if (session().library !== library) {
      this.release();
      return;
    }
    this.post({ type: 'load', plan, bank }, transferBank(bank));
    if (options) {
      const recorder = (this.recorder = new Recorder(options, this.info, this.prefs));
      const pool = Array.from({ length: 8 }, () => recorder.page());
      this.post({ type: 'take', take: recorder.take, pool }, pool.flatMap(postTransfers));
      this.monitor(options.monitorLevel, options.monitorMap);
      recordingPeaks.clear();
      for (const { lane } of options.targets) recordingPeaks.set(lane ?? '', new LivePeaks());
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
    this.change = useConsole.subscribe((now, prev) => {
      if (this.disposed) return;
      if (now.listen !== prev.listen) this.setTap();
      if (now.library !== prev.library) {
        this.interrupt();
        return;
      }
      if (now.project === prev.project || !backing || this.renderFrame) return;
      this.renderFrame = requestAnimationFrame(() => {
        this.renderFrame = 0;
        void this.update().catch(this.fail);
      });
    });
    if (backing && (session().project !== project || session().library !== library)) await this.update();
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
        const { project, library } = session();
        const plan = sessionPlan(backingProject(project, library, transport().recording), library, this.ctx.sampleRate);
        let additions: Bank;
        if ([...neededMedia(plan)].some((id) => !this.bank.has(id))) {
          additions = await prepareBank(plan, library, this.controller.signal, () => {}, this.bank);
          if (this.disposed) return;
          for (const [id, value] of additions) this.bank.set(id, value);
        }
        this.post(
          { type: 'mix', plan: planChanges(plan, this.plan), additions },
          additions ? transferBank(additions) : [],
        );
        this.plan = plan;
      } while (this.pendingMix && !this.disposed);
    } finally {
      this.updating = false;
    }
  }

  private playPlan(plan: Plan) {
    let frame = Math.round(transport().seconds * plan.rate);
    if (plan.loop && (frame >= plan.end || frame < plan.start)) frame = plan.start;
    else if (frame >= plan.frames) frame = 0;
    this.post({ type: 'play', frame });
    set({ phase: 'playing', progress: 0, seconds: frame / plan.rate });
  }
  async resume() {
    try {
      await resumeOutput(this.ctx);
      if (!this.disposed) {
        this.post({ type: 'resume' });
        set({ phase: 'playing' });
      }
    } catch (e) {
      this.fail(e);
    }
  }
  pause() {
    this.post({ type: 'pause' });
    set({ phase: 'paused' });
    silenceLevels();
    void this.ctx.suspend().catch(this.fail);
  }
  seek(seconds: number) {
    this.post({ type: 'seek', frame: Math.round(seconds * this.ctx.sampleRate) });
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
      case 'loaded':
        this.order = data.order;
        break;
      case 'latency':
        this.measured?.(data.input);
        break;
      case 'clock': {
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
            recordingPeaks.get(lane).add(Math.max(left, right));
            if (lane) levels.set(lane, { left, right, over: Math.max(left, right) >= 1 || !!levels.get(lane)?.over });
          }
        }
        set({
          ...((data.playing && status.phase !== 'paused') ||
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
        const recycle = (block: Planes) => {
          if (!this.disposed && block.length === 2) this.post({ type: 'recycle', block }, postTransfers(block));
        };
        if (tap && data.channel === tapSource()) tap.callback(data.block, this.ctx.sampleRate, recycle);
        else recycle(data.block);
        break;
      }
      case 'page':
        if (this.recorder) {
          this.recorder.write(data.page, data.length);
          try {
            const page = this.recorder.page();
            this.post({ type: 'spare', page }, postTransfers(page));
          } catch {
            this.stop('Insufficient memory to continue recording.');
          }
        }
        break;
      case 'end':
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

export function toggleConsole() {
  if (useAppStore.getState().isProcessing || !session().duration) return;
  const { phase } = transport();
  if (phase === 'playing') current?.pause();
  else if (phase === 'paused' && current) void current.resume();
  else if (phase === 'preparing') current?.release();
  else if (phase === 'idle') {
    current = new Driver(false);
    void current.start(devices());
  }
}
export function seek(seconds: number) {
  if (recordingPhase(transport().phase)) return;
  const position = Math.max(0, seconds);
  set({ seconds: position });
  current?.seek(position);
}
export function stopConsole(reset = false) {
  if (transport().phase === 'saving') return;
  current?.stop();
  if (reset && !recordingPhase(transport().phase))
    seek(session().project.loop ? (session().project.range?.start ?? 0) : 0);
}
export function setVolume(db: number) {
  set({ volume: db });
  current?.volume(db);
}
export function checkInput(prefs: DeviceConfig, monitor: number, options?: RecordOptions, maps?: string[]) {
  if (useAppStore.getState().isProcessing) return;
  if (options && current?.capture && transport().phase === 'ready') {
    void current.recordChecked(prefs, options, monitor);
    return;
  }
  current?.release();
  current = new Driver(true);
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
    if (recordingPhase(transport().phase) || session().dirty || transport().recovery.length) {
      e.preventDefault();
      e.returnValue = true;
    }
  });
}
