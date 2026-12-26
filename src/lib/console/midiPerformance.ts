import { create } from 'zustand';
import { useAppStore } from '../../store';
import { onConsole, useStudio } from './actions';
import { session, change, setSession, useConsole } from './session';
import { clamp, editedSource, maxTime, type Track } from './model';
import {
  beginMidiTake,
  playInstrument,
  recordingPhase,
  stopConsole,
  toggleConsole,
  transport,
  useTransport,
} from './transport';
import { activeChords } from './midiLanes';
import { chordVoices } from './midiDevices';
import { closePreview, previewInstrument } from './midiPreview';
import {
  noteLimit,
  expressionLimit,
  withExpression,
  wheelBend,
  type Expression,
  type MidiGesture,
  type MidiNote,
} from './instrument';

type Pending = { id: string; pitch: number; velocity: number; start: number; end?: number; expression?: Expression[] };
type Held = {
  voices: { pitch: number; velocity: number }[];
  event: Pending;
  key: string;
  track: string;
  pedal: string;
  down: boolean;
};
type Take = { track: string; notes: Pending[]; full: boolean; points: number };
const centered = { bend: 0, modulation: 0 };
// Synth reserves -1 for local live voices. The 16 hardware channels keep
// independent controllers, even when a take uses both kinds of keys.
const localChannel = -1;
// The virtual keyboard used by a collaborator must not bend the notes
// currently held by the local keyboard or an external MIDI controller.
export const auditionChannel = -2;
export function auditionWheels(track: string, pedal: string, bend: number, modulation: number) {
  for (const h of held.values())
    if (h.track === track && h.pedal === pedal)
      return sound(track, {
        type: 'control',
        id: '',
        pitch: 0,
        velocity: 0,
        channel: auditionChannel,
        bend,
        modulation,
      });
  return false;
}
type PerformanceState = {
  held: Held[];
  revision: number;
  recording?: Take;
  keyboard: boolean;
  keyPosition: number;
  drumBase: number;
  padPage: number;
  velocity: number;
  sustain: boolean;
  wheels: typeof centered;
  ports: { id: string; label: string }[];
  device?: string;
  channel: number;
  listening: boolean;
  connecting: boolean;
  warning: string;
};
export const usePerformance = create<PerformanceState>(() => ({
  held: [],
  revision: 0,
  keyboard: true,
  keyPosition: 35, // Middle C, in white keys from MIDI 0.
  drumBase: 36,
  padPage: 0,
  velocity: 98,
  sustain: false,
  wheels: centered,
  ports: [],
  channel: -1,
  listening: false,
  connecting: false,
  warning: '',
}));
export const performanceState = usePerformance.getState;
export const performanceUpdate = usePerformance.setState;
const warning = (message: string) => performanceUpdate({ warning: message });

let take: Take;
let clock = 0;
const held = new Map<string, Held>();
const pedals = new Set<string>();
const channels = Array.from({ length: 16 }, () => ({ bend: 0, modulation: 0 }));
function resetControllers() {
  for (const c of channels) c.bend = c.modulation = 0;
}
function announce() {
  performanceUpdate((s) => ({ held: [...held.values()], revision: s.revision + 1 }));
}
function position() {
  const status = transport();
  // Worklet acknowledgments replace the estimate. The estimate remains
  // useful for a held key released by stopping the transport itself.
  const elapsed = status.phase === 'playing' ? Math.min(0.035, (performance.now() - clock) / 1000) : 0;
  return clamp(status.seconds + elapsed, 0, maxTime - 0.001);
}
const fail = (text: string) => warning(text);
function sound(track: string, event: MidiGesture, ack?: (time: number) => void) {
  const { phase, midi } = transport();
  if (phase === 'playing' || (midi && phase === 'preparing')) return playInstrument(track, event, ack);
  if (phase === 'idle' || phase === 'paused') return previewInstrument(track, event, fail);
  return false;
}

function release(key: Held) {
  const { track, event } = key;
  held.delete(event.id);
  event.end = position();
  const draft = take;
  sound(
    track,
    { type: 'off', id: event.id, pitch: key.voices[0].pitch, velocity: 0 },
    draft
      ? (time) => {
          if (take !== draft) return;
          event.end = time;
          announce();
        }
      : undefined,
  );
  // Release precisely the notes we started even if the chord is edited,
  // disabled or removed while sustain is down.
  for (let i = 1; i < key.voices.length; i++)
    sound(track, { type: 'off', id: event.id + '-v' + i, pitch: key.voices[i].pitch, velocity: 0 });
}

export function noteOff(key: string) {
  for (const h of held.values())
    if (h.key === key && h.down) {
      h.down = false;
      if (!pedals.has(h.pedal)) release(h);
    }
  announce();
}
// Two touches can start playing before a horizontal gesture is identifiable.
// Retract only the still-depressed on-screen note. Earlier pedal-held notes,
// external keyboards and other fingers must survive a navigation gesture.
export function cancelKeyTouch(key: string) {
  for (const h of held.values()) {
    if (h.key !== key || !h.down) continue;
    const index = take?.notes.indexOf(h.event) ?? -1;
    if (index >= 0) {
      take.points -= h.event.expression?.length ?? 0;
      take.notes.splice(index, 1);
    }
    release(h);
    announce();
    return;
  }
}
export function noteOn(
  key: string,
  pitch: number,
  velocity: number,
  selected: string,
  pedal = 'local',
  channel = localChannel,
  auditionCut?: number,
  wheels?: typeof centered,
) {
  if (!Number.isFinite(pitch) || !Number.isFinite(velocity) || velocity < 1 || pitch < 0 || pitch > 127) return;
  if (!onConsole(useStudio.getState()) || document.hidden) return;
  const track = take?.track ?? selected;
  const { project, library } = session();
  const t = project.tracks.find((candidate) => candidate.id === track);
  if (!t?.instrument) return;
  if (editedSource(t, library)) {
    warning('Select the live instrument in Channel to play MIDI.');
    return;
  }
  if (recordingPhase(transport().phase)) {
    warning('Finish audio recording to play the instrument.');
    return;
  }
  for (const h of held.values())
    if (h.key === key && h.down) {
      h.down = false;
      if (!pedals.has(h.pedal)) release(h);
    }
  const draft = take;
  if (draft && draft.notes.length + t.instrument.notes.length >= noteLimit) {
    draft.full = true;
    stopConsole();
    return;
  }
  const event: Pending = {
    id: crypto.randomUUID(),
    start: position(),
    pitch: Math.round(pitch),
    velocity: Math.min(127, Math.round(velocity)),
  };
  const controls =
    channel === auditionChannel ? wheels : channel === localChannel ? performanceState().wheels : channels[channel];
  const initial = controls && (controls.bend || controls.modulation) ? { at: event.start, ...controls } : undefined;
  if (draft && initial && draft.points >= expressionLimit) {
    stopConsole();
    warning('MIDI expression storage is full. Continue on another instrument track.');
    return;
  }
  // Preview a specific layer without spreading it into a chord. A
  // recorded performance always follows the actual MIDI routing.
  if (draft) auditionCut = undefined;
  const voices = chordVoices(
    event.pitch,
    event.velocity,
    auditionCut === undefined ? activeChords(t, event.start) : undefined,
  );
  const play = sound(
    track,
    { ...event, ...voices[0], ...controls, channel, auditionCut, type: 'on' },
    draft
      ? (time) => {
          if (take !== draft) return;
          event.start = time;
          if (initial) initial.at = time;
          announce();
        }
      : undefined,
  );
  if (!play) return;
  for (let i = 1; i < voices.length; i++)
    sound(track, { ...voices[i], ...controls, channel, type: 'on', id: event.id + '-v' + i });
  if (performanceState().warning) warning('');
  if (draft) {
    if (initial) {
      event.expression = [initial];
      draft.points++;
    }
    draft.notes.push(event);
  }
  held.set(event.id, { track, key, event, voices, pedal, down: true });
  announce();
}

// One worklet message per wheel event, regardless of chord size. Each
// recorded note carries its own copy after normalization, so splitting,
// moving or stretching it cannot affect its neighbors.
function controller(channel: number, bend: number, modulation: number) {
  const local = channel === localChannel;
  const state = local ? performanceState().wheels : channels[channel];
  if (state.bend === bend && state.modulation === modulation) return;
  if (local) performanceUpdate({ wheels: { bend, modulation } });
  else {
    state.bend = bend;
    state.modulation = modulation;
  }
  const pedal = local ? 'local' : 'midi:' + channel;
  const draft = take;
  const point: Expression = { at: position(), bend, modulation };
  let track: string;
  for (const h of held.values())
    if (h.pedal === pedal) {
      track = h.track;
      if (!draft) break;
      if (draft.points >= expressionLimit) {
        stopConsole();
        warning('MIDI expression storage is full. Continue on another instrument track.');
        return;
      }
      (h.event.expression ??= []).push(point);
      draft.points++;
    }
  if (track)
    sound(
      track,
      { type: 'control', id: '', pitch: 0, velocity: 0, channel, bend, modulation },
      draft
        ? (time) => {
            if (draft === take) point.at = time;
          }
        : undefined,
    );
}

export function playWheel(kind: keyof typeof centered, value: number) {
  if (!Number.isFinite(value)) return;
  const { bend, modulation } = performanceState().wheels;
  if (kind === 'bend') controller(localChannel, Math.round(clamp(value, -2, 2) * 100) / 100, modulation);
  else controller(localChannel, bend, Math.round(clamp(value, 0, 127)));
}
export function resetWheels() {
  controller(localChannel, 0, 0);
}

function lift(pedal: string) {
  pedals.delete(pedal);
  for (const h of held.values()) if (h.pedal === pedal && !h.down) release(h);
  announce();
}
export function sustainLocal(down: boolean) {
  if (down) pedals.add('local');
  else lift('local');
  performanceUpdate({ sustain: down });
}

export function releaseKeys(prefix: string) {
  for (const h of held.values()) if (h.key.startsWith(prefix)) release(h);
  announce();
}

// One-shot pads outlive key-up, so their track may have no held keys.
export function silenceKeys(track: string) {
  for (const h of held.values()) if (h.track === track) release(h);
  sound(track, { type: 'panic', id: '', pitch: 0, velocity: 0 });
  announce();
}
export function panic() {
  const tracks = new Set<string>();
  const end = position();
  for (const h of held.values()) {
    tracks.add(h.track);
    h.event.end = end;
  }
  for (const track of tracks) sound(track, { type: 'panic', id: '', pitch: 0, velocity: 0 });
  held.clear();
  pedals.clear();
  performanceUpdate({ sustain: false, wheels: centered });
  announce();
}

function finish(end: number) {
  if (!take) return;
  const draft = take;
  take = undefined;
  const track = session().project.tracks.find((t) => t.id === draft.track);
  held.clear();
  pedals.clear();
  performanceUpdate({ recording: undefined, held: [], sustain: false, wheels: centered });
  if (!track?.instrument || !draft.notes.length) return;
  const existing = track.instrument.notes;
  const notes: MidiNote[] = [];
  for (const note of draft.notes) {
    if (notes.length + existing.length === noteLimit) {
      draft.full = true;
      break;
    }
    const start = clamp(note.start, 0, maxTime - 0.002);
    const duration = clamp((note.end ?? end) - start, 0.002, maxTime - start);
    notes.push(
      withExpression({ id: note.id, pitch: note.pitch, velocity: note.velocity, start, duration }, note.expression),
    );
  }
  const merged = existing.concat(notes).sort((a, b) => a.start - b.start);
  change(track.id, { instrument: { ...track.instrument, notes: merged } }, 'Record MIDI');
  if (draft.full) warning('Recording stopped at the 50,000 note track limit.');
}

export function toggleMidiTake(track?: Track) {
  if (transport().midi) {
    toggleConsole();
    return;
  }
  if (!track?.instrument || recordingPhase(transport().phase) || useAppStore.getState().isProcessing) return;
  if (editedSource(track, session().library)) {
    warning('Select the live instrument in Channel before recording MIDI.');
    return;
  }
  if (track.instrument.notes.length >= noteLimit) {
    warning('This track already contains 50,000 notes.');
    return;
  }
  panic();
  closePreview();
  setSession({ track: track.id, selected: [] });
  // Only start collecting if the transport accepted the take. Opening a
  // MIDI take does not ask for microphone or MIDI hardware permission.
  beginMidiTake();
  if (!transport().midi) return;
  take = {
    track: track.id,
    notes: [],
    full: false,
    points: track.instrument.notes.reduce((sum, n) => sum + (n.expression?.length ?? 0), 0),
  };
  performanceUpdate({ recording: take, warning: '' });
}
useTransport.subscribe((s, prev) => {
  if (s.seconds !== prev.seconds || s.phase !== prev.phase) clock = performance.now();
  if (prev.midi && !s.midi) finish(Math.max(prev.seconds, s.seconds));
  if (s.phase !== prev.phase && (s.phase === 'idle' || s.phase === 'paused' || (s.phase === 'preparing' && !s.midi))) {
    if (held.size || pedals.size) panic();
  }
});
useConsole.subscribe((s, prev) => {
  if (take && s.project !== prev.project && !s.project.tracks.some((t) => t.id === take.track)) stopConsole();
  if (s.track !== prev.track) {
    if (held.size || pedals.size) panic();
    else resetWheels();
    closePreview();
  }
});

let access: MIDIAccess;
let input: MIDIInput;
let request = 0;
function ports() {
  if (!access) return;
  const choices = [...access.inputs.values()]
    .filter((p) => p.state !== 'disconnected')
    .map((p, i) => ({ id: p.id, label: p.name || 'Input ' + (i + 1) }));
  performanceUpdate({ ports: choices });
  if (input && !choices.some((p) => p.id === input.id)) {
    disconnectInput();
    warning('MIDI input disconnected. Choose a connected port to continue.');
  }
}

function message(e: MIDIMessageEvent) {
  const data = e.data;
  if (!data || data.length < 3 || document.hidden || !onConsole(useStudio.getState())) return;
  const cmd = data[0] & 0xf0,
    channel = data[0] & 15,
    pitch = data[1],
    velocity = data[2];
  if (pitch > 127 || velocity > 127) return;
  const chosen = performanceState().channel;
  if (chosen !== -1 && channel !== chosen) return;
  const pedal = 'midi:' + channel,
    key = pedal + ':' + pitch;
  if (cmd === 0x90 && velocity) noteOn(key, pitch, velocity, session().track, pedal, channel);
  else if (cmd === 0x80 || cmd === 0x90) noteOff(key);
  else if (cmd === 0xe0) controller(channel, wheelBend(pitch + 128 * velocity), channels[channel].modulation);
  else if (cmd === 0xb0) {
    if (pitch === 1) controller(channel, channels[channel].bend, velocity);
    if (pitch === 121) controller(channel, 0, 0);
    if (pitch === 64 && velocity >= 64) pedals.add(pedal);
    if ((pitch === 64 && velocity < 64) || pitch === 121) lift(pedal);
    if (pitch === 123 || pitch === 120) {
      lift(pedal);
      releaseKeys(pedal + ':');
    }
  }
}

function disconnectInput() {
  resetControllers();
  if (input) {
    input.onmidimessage = null;
    void input.close().catch(() => {});
    input = undefined;
  }
  releaseKeys('midi:');
  for (const p of pedals) if (p.startsWith('midi:')) pedals.delete(p);
  performanceUpdate({ device: undefined });
}
export function disconnectMidi() {
  request++;
  if (access) access.onstatechange = null;
  access = undefined;
  disconnectInput();
  performanceUpdate({ ports: [], listening: false, connecting: false });
}
export function chooseMidiChannel(channel: number) {
  resetControllers();
  releaseKeys('midi:');
  for (const p of pedals) if (p.startsWith('midi:')) pedals.delete(p);
  performanceUpdate({ channel });
}
export async function chooseMidiInput(id: string) {
  disconnectInput();
  const candidate = access?.inputs.get(id);
  if (!candidate) return;
  input = candidate;
  candidate.onmidimessage = message;
  try {
    await candidate.open();
    if (input === candidate) performanceUpdate({ device: candidate.id, warning: '' });
  } catch {
    if (input === candidate) {
      disconnectInput();
      warning('MIDI input could not be opened. Close other apps using it or choose a different device.');
    }
  }
}
export async function connectMidi() {
  if (!navigator.requestMIDIAccess) {
    warning('This browser has no Web MIDI input. Play with the on-screen or computer keyboard.');
    return;
  }
  const serial = ++request;
  performanceUpdate({ connecting: true, warning: '' });
  try {
    const device = await navigator.requestMIDIAccess({ sysex: false });
    if (serial !== request) return;
    access = device;
    access.onstatechange = ports;
    performanceUpdate({ listening: true, connecting: false });
    ports();
    const first = performanceState().ports[0];
    if (first) await chooseMidiInput(first.id);
  } catch {
    if (serial === request)
      performanceUpdate({
        connecting: false,
        warning: 'MIDI access unavailable. Check browser permissions or use the on-screen keys.',
      });
  }
}

useStudio.subscribe((s, prev) => {
  if (!onConsole(s) && onConsole(prev)) {
    panic();
    closePreview();
    disconnectMidi();
  }
});
if (typeof window !== 'undefined') {
  window.addEventListener('blur', panic);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) panic();
  });
  window.addEventListener('pagehide', () => {
    panic();
    closePreview();
    disconnectMidi();
  });
}
