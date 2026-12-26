import {
  AutomationTake,
  trackPosition,
  type AutomationMode,
  type Punch,
  type Touch,
  type Writing,
  type AutomationInput,
} from './automationTake';
import { stripFor, type Project, type Library } from './model';

export type AutomationSession = {
  modes: Record<string, AutomationMode>;
  rolling: boolean;
  monitor?: Project;
  writing: Writing;
};
type State = AutomationSession & { project: Project; library: Library };
type Update = Partial<AutomationSession>;
export function monitorProject(s: Pick<State, 'project' | 'monitor'>) {
  return s.monitor ?? s.project;
}

export function monitorTrack(s: Pick<State, 'project' | 'monitor'>, id: string) {
  return s.monitor?.tracks[trackPosition(s.project, id)];
}

// A lane being written belongs to the pending pass. Editing the stale
// saved version in a point editor would silently discard that gesture.
export function pendingLane(s: State, id: string, key: string) {
  const t = monitorTrack(s, id);
  if (!t) return false;
  const old = s.project.tracks[trackPosition(s.project, id)];
  return t !== old && stripFor(t, s.library).curves[key] !== stripFor(old, s.library).curves[key];
}

export function modeFor(s: Pick<State, 'modes'>, id: string): AutomationMode {
  return Object.hasOwn(s.modes, id) ? s.modes[id] : 'read';
}
export function canRecord(s: Pick<State, 'modes' | 'rolling'>, id: string) {
  return s.rolling && modeFor(s, id) !== 'read';
}

// The audio driver owns the clock. Armed modes and the monitor mix are
// session tools, never persisted into a template, undo entry or open file.
export class AutomationRecorder {
  private clock?: () => Punch;
  private take?: AutomationTake;
  private playbackId?: string;
  position() {
    return this.clock && { ...this.clock(), playbackId: this.playbackId };
  }
  owner(id: string, key: string) {
    return this.take?.owner(id, key);
  }
  // Inspect the mix as if stopped at this instant. Materialize the
  // historical curve only on demand, never in the real-time monitor.
  snapshot(track?: string) {
    const position = this.position();
    if (!this.take || !position) return { project: this.read().project, position };
    if (this.take.advance(position)) this.publish();
    return { project: this.take.snapshot(position, track), position };
  }
  constructor(
    private read: () => State,
    private update: (next: Update) => void,
    private commit: (next: Update, project: Project, limited: boolean) => void,
  ) {}
  private prepare() {
    const { project, library } = this.read();
    return (this.take ??= new AutomationTake(project, library));
  }
  private publish(update: Update = {}) {
    const s = this.read();
    const view = this.take?.view;
    const monitor = view === s.project ? undefined : view;
    const writing = this.take?.writing ?? s.writing;
    if (monitor !== s.monitor || writing !== s.writing || update.modes || update.rolling !== undefined)
      this.update({ ...update, monitor, writing });
  }
  reset() {
    this.take = undefined;
    this.clock = undefined;
    this.playbackId = undefined;
  }

  // Normal edits such as moving a clip or adjusting a track in Read remain
  // independent. Never copy the monitor's temporary held tails to history.
  rebase(project: Project) {
    if (!this.take) return;
    this.take.rebase(project);
    const view = this.take.view;
    return { monitor: view === project ? undefined : view, writing: this.take.writing };
  }
  begin(clock: () => Punch) {
    this.clock = clock;
    this.playbackId = crypto.randomUUID();
    const at = clock();
    const { modes } = this.read();
    for (const id in modes) {
      if (modes[id] === 'write') this.prepare().write(id, at);
      else if (modes[id] !== 'read') this.prepare().arm(id);
    }
    this.publish({ rolling: true });
  }
  mode(id: string, mode: AutomationMode) {
    this.setModes(new Map([[id, mode]]));
  }
  // Switching several channels together must not briefly disarm the
  // transport and split a single pass into two undo entries.
  setModes(changes: ReadonlyMap<string, AutomationMode>) {
    const s = this.read();
    const modes = { ...s.modes };
    const at = this.clock?.();
    let changed = false;
    for (const [id, mode] of changes) {
      if (modeFor(s, id) === mode || trackPosition(s.project, id) === undefined) continue;
      changed = true;
      if (mode === 'read') delete modes[id];
      else modes[id] = mode;
      if (at) {
        this.take?.punchOut(at, id);
        if (mode === 'write') this.prepare().write(id, at);
        else if (mode !== 'read') this.prepare().arm(id);
      }
    }
    if (!changed) return;
    if (at && !Object.keys(modes).length && this.take) this.flush({ modes });
    else this.publish({ modes });
    return at;
  }

  // The caller has validated every track, control, ownership and value.
  // Publish all changes together with one worklet clock read.
  perform(moves: ReadonlyMap<string, AutomationInput>, token?: Touch, release = false) {
    const position = this.position();
    if (!position) return;
    const s = this.read();
    const take = this.prepare();
    for (const [id, values] of moves) take.input(id, modeFor(s, id), position, values, token);
    if (release && token) take.release(position, token);
    this.publish();
    return position;
  }
  input(id: string, values: AutomationInput, token?: Touch) {
    if (!this.clock) return false;
    const mode = modeFor(this.read(), id);
    if (mode === 'read') return false;
    const accepted = this.prepare().input(id, mode, this.clock(), values, token);
    if (accepted) this.publish();
    return accepted;
  }
  trace(id: string, key: string) {
    return this.take?.trace(id, key);
  }
  release(token: Touch) {
    if (this.take?.release(this.clock(), token)) this.publish();
  }
  tick() {
    if (this.take?.advance(this.clock())) this.publish();
  }
  private flush(next: Update) {
    const take = this.take;
    this.take = undefined;
    const s = this.read();
    const view = take?.view ?? s.project;
    this.commit({ ...next, monitor: undefined, writing: {} }, view, !!take?.limited);
  }
  seek(reposition: () => void) {
    const from = this.take && this.clock();
    reposition();
    if (from) {
      this.take.jump(from, this.clock());
      this.publish();
    }
  }
  finish(keepRolling = false) {
    if (!this.clock) return;
    this.take?.punchOut(this.clock());
    if (!keepRolling) {
      this.clock = undefined;
      this.playbackId = undefined;
    }
    const modes = { ...this.read().modes };
    // Write overwrites every enabled envelope and is deliberately one-shot.
    for (const id in modes) if (modes[id] === 'write') delete modes[id];
    this.flush({ modes, rolling: keepRolling });
  }
}
