// A keyboard should sound before the first note exists on the timeline.
// Use the regular playback worklet and output pair, with no input device,
// clip buffers or running arrangement. Hand back ownership on transport
// start. The regular transport handles note events during playback.
import workletUrl from './audio.worklet.ts?worker&url';
import { claimAudioSession, releaseAudioSession, restoreAudioSession } from '../audioSession';
import { subscribeSample, displaySample } from './sampleScope';
import { createOutput, currentDevice, devices, resumeOutput, connectHardware } from './devices';
import { buildPlan, planChanges, transferChanges, samples, type Plan } from './graph';
import { session, useConsole } from './session';
import { dbToGain, MASTER, maxTime } from './model';
import { useTransport, transport, levels } from './transport';
import type { Command, Event } from './processor';
import type { MidiGesture, InstrumentState } from './instrument';

const keyboardStates = new WeakMap<InstrumentState, InstrumentState>();
function keyboardState(i: InstrumentState) {
  let state = keyboardStates.get(i);
  if (!state) {
    state = { ...i, notes: [] };
    keyboardStates.set(i, state);
  }
  return state;
}
export function keyboardPlan(track: string, rate: number) {
  const { project } = session();
  const dry = {
    ...project,
    clips: [],
    videos: [],
    range: null,
    loop: false,
    click: false,
    tracks: project.tracks.map((t) => ({
      ...t,
      // Keys have already gone through the live chord processor. A
      // stopped transport must never start a sequencer or melody here.
      midiDevices: undefined,
      instrument: t.id === track && t.instrument ? keyboardState(t.instrument) : undefined,
    })),
  };
  const plan = buildPlan(dry, new Map(), rate);
  const kept = new Set([track, MASTER]);
  for (const c of plan.channels) if (kept.has(c.id)) for (const r of c.routes) kept.add(r.target);
  plan.channels = plan.channels.filter((c) => kept.has(c.id));
  plan.frames = plan.end = samples(maxTime * 2, rate);
  return plan;
}

type Sender = (cmd: Command) => void;
type Preview = { track: string; ctx: AudioContext; close: () => void; send: (event: MidiGesture) => void };
let preview: Preview;
export const closePreview = () => preview?.close();

function open(track: string, fail: (text: string) => void): Preview {
  const ctx = createOutput(devices().rate);
  let node: AudioWorkletNode;
  let plan: Plan;
  let order: string[] = [];
  let detachSample: (() => void) | undefined;
  let timer = 0;
  let lastVoice = 0;
  // One-shots can outlive key-up by minutes. Allow the last voice to
  // finish, then keep the same idle grace period for effect tails.
  const grace = 12000;
  function idle() {
    const remaining = lastVoice + grace - performance.now();
    if (remaining > 0) timer = window.setTimeout(idle, Math.ceil(remaining));
    else close();
  }
  let closed = false;
  const queue: MidiGesture[] = [];
  const keys = new Set<string>();
  const post: Sender = (cmd) => node.port.postMessage(cmd, cmd.type === 'mix' ? transferChanges(cmd.plan) : []);
  const volume = () => post({ type: 'volume', level: dbToGain(transport().volume) });
  const unsubscribe = useConsole.subscribe((s, old) => {
    if (!node || s.project.tracks === old.project.tracks) return;
    if (!s.project.tracks.some((t) => t.id === track)) return close();
    const next = keyboardPlan(track, ctx.sampleRate);
    const delta = planChanges(next, plan);
    if (delta.channels.length || delta.order) post({ type: 'mix', plan: delta });
    plan = next;
  });
  const playback = useTransport.subscribe((s, old) => {
    if (s.phase !== 'idle' && s.phase !== 'paused') close();
    else if (node && s.volume !== old.volume) volume();
  });
  function close() {
    if (closed) return;
    closed = true;
    unsubscribe();
    playback();
    detachSample?.();
    displaySample();
    clearTimeout(timer);
    window.removeEventListener('pagehide', close);
    node?.port.close();
    node?.disconnect();
    releaseAudioSession(close);
    if (ctx.state !== 'closed') void ctx.close().then(restoreAudioSession, restoreAudioSession);
    for (const id of order) {
      const meter = levels.get(id);
      if (meter) meter.left = meter.right = 0;
    }
    if (preview?.ctx === ctx) preview = undefined;
  }
  function error(message: string) {
    if (closed) return;
    close();
    fail(message);
  }
  function send(event: MidiGesture) {
    if (closed) return;
    if (event.type === 'on') keys.add(event.id);
    if (event.type === 'off') keys.delete(event.id);
    if (event.type === 'panic') keys.clear();
    clearTimeout(timer);
    if (!keys.size) timer = window.setTimeout(idle, grace);
    if (node) post({ type: 'midi', track, event });
    else queue.push(event);
  }

  window.addEventListener('pagehide', close);
  if (transport().phase !== 'paused') claimAudioSession('playback', close);
  // resume() is intentionally synchronous with the original gesture.
  void (async () => {
    try {
      if (!ctx.audioWorklet) throw new Error('Key monitoring needs a secure page with AudioWorklet support.');
      await Promise.all([resumeOutput(ctx), ctx.audioWorklet.addModule(workletUrl)]);
      if (closed) return;
      node = new AudioWorkletNode(ctx, 'xpectrum-console', {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
      });
      node.onprocessorerror = () => error('Instrument monitoring stopped. Check Audio I/O.');
      node.port.onmessage = ({ data }: { data: Event }) => {
        if (closed) return;
        if (data.type === 'error') error(data.message);
        if (data.type === 'loaded') order = data.order;
        if (data.type === 'clock') {
          if (data.sample) displaySample(data.sample);
          if (data.liveNotes) lastVoice = performance.now();
          for (let i = 0; i < order.length; i++) {
            const id = order[i],
              meter = levels.get(id) ?? { left: 0, right: 0, over: false };
            meter.left = data.peaks[i * 2];
            meter.right = data.peaks[i * 2 + 1];
            meter.over ||= meter.left > 1 || meter.right > 1;
            levels.set(id, meter);
          }
        }
      };
      connectHardware(node, ctx);
      detachSample = subscribeSample((id) => post({ type: 'sampleView', track: id }));
      plan = keyboardPlan(track, ctx.sampleRate);
      volume();
      post({ type: 'load', bank: new Map(), plan });
      post({ type: 'play', frame: samples(transport().seconds, ctx.sampleRate) });
      for (const event of queue) post({ type: 'midi', track, event });
      queue.length = 0;
    } catch (reason) {
      error(reason instanceof Error ? reason.message : 'Check the output device in Audio I/O.');
    }
  })();
  return { track, ctx, close, send };
}

export function previewInstrument(track: string, event: MidiGesture, fail: (message: string) => void) {
  if (event.type === 'on') {
    if (preview && (!currentDevice(preview.ctx) || preview.track !== track)) closePreview();
    if (!preview)
      try {
        preview = open(track, fail);
      } catch (e) {
        fail(e instanceof Error ? e.message : 'Check the output device in Audio I/O.');
        return false;
      }
  }
  if (preview?.track === track) {
    preview.send(event);
    return true;
  }
  return false;
}
