import { create } from 'zustand';
import { recordingConfigured, capturePlan } from './recordDefaults';
import { devices } from './devices';
import { useAppStore } from '../../store';
import { stopLiveInput } from '../audioSession';
import { selectRecording } from '../useAudioPlayback';
import { buildPlan, revisionOf } from './graph';
import { printFor } from './model';
import { session, change, setSession, clearProject, restoreProject, isEmptySession } from './session';
import { loadDemo, type DemoProgress } from './demo';
import { entranceTime, type DemoEntrance } from './demoScore';
import { releaseWarps } from './warpAudio';
import type { OpenedSession } from './project';
import type { SessionTemplate } from './templates';
import { checkInput, levels, mixRate, recordingPhase, seek, stopConsole, transport } from './transport';
import { renderChannel } from './prepare';
import { analyze } from './documents';
import { GrowingSpectrum } from '../audioEngine';

export type View = 'spectrogram' | 'console' | 'metering';
type Studio = {
  view: View;
  consoleMeters: boolean;
  popup: 'open' | 'record' | 'take' | 'io' | 'mixdown' | 'save' | 'sonify' | 'templates' | null;
  media?: { files: File[]; drop?: import('./files').Drop; settings?: Partial<import('../sonify/model').Settings> };
  anchor?: DOMRect;
  busy?: { label: string; progress: number; controller: AbortController; demo?: DemoProgress };
};
export const useStudio = create<Studio>(() => ({ view: 'spectrogram', consoleMeters: false, popup: null }));
const set = useStudio.setState;
export const onConsole = (s: Studio) => s.view === 'console' || (s.view === 'metering' && s.consoleMeters);
export const showChooser = (button: Element) => set({ popup: 'open', anchor: button.getBoundingClientRect() });
export function popup(next: Studio['popup'], media?: Studio['media']) {
  if (next === 'record') {
    const { phase, midi } = transport();
    if (phase === 'recording') {
      stopConsole();
      return;
    }
    if (midi || recordingPhase(phase) || phase === 'checking' || useAppStore.getState().isProcessing) return;
    if (recordingConfigured()) {
      const consoleMode = onConsole(useStudio.getState());
      const app = useAppStore.getState();
      const plan = capturePlan(
        session().project,
        consoleMode,
        transport().seconds,
        'Take ' + (app.recordings.length + 1),
      );
      stopLiveInput();
      stopConsole();
      app.setIsPlaying(false);
      if (!consoleMode) navigate('spectrogram');
      set({ popup: consoleMode ? null : 'take' });
      // Preserve transient user activation for getUserMedia and the output.
      checkInput(devices(), plan.monitorLevel, plan, undefined, consoleMode);
      return;
    }
  }
  if (next) {
    // Opening setup or saving via a shortcut must not terminate a live
    // take or leave a permission request recording behind a second dialog.
    const { phase, midi } = transport();
    if (midi || phase === 'checking' || recordingPhase(phase)) return;
    stopLiveInput();
    stopConsole();
    useAppStore.getState().setIsPlaying(false);
  }
  set({ popup: next, media });
}

export function navigate(view: View, meterConsole?: boolean) {
  const state = useStudio.getState();
  const consoleMeters = view === 'metering' && (meterConsole ?? onConsole(state));
  const from = onConsole(state),
    to = view === 'console' || consoleMeters;
  const app = useAppStore.getState();
  if (from !== to) {
    if (recordingPhase(transport().phase)) return;
    if (from) stopConsole();
    if (to) {
      app.setIsPlaying(false);
      stopLiveInput();
    }
  }
  if (view !== 'spectrogram') app.setMonitor(null);
  set({ view, consoleMeters });
  if (view === 'spectrogram' && from && !app.isProcessing) {
    const media = session().library.get(app.activeRecording);
    if (media?.print && !media.print.edited && media.version === media.print.base && app.audioHistory.length === 1) {
      void editOutput(media.print.track);
    }
  }
}

export function closeSource() {
  const state = useAppStore.getState();
  if (state.isProcessing || recordingPhase(transport().phase)) return;
  const active = state.activeRecording;
  const media = state.recordings.find((f) => f.id === active);
  const arrangement = session();
  const pending =
    media?.placement ||
    media?.consolePrint?.edited ||
    state.audioHistory.length > 1 ||
    ((arrangement.dirty || arrangement.monitor) && arrangement.project.clips.some((c) => c.source === active));
  if (pending && !window.confirm('Close this recording and remove its clips and edits from the session?')) return;
  if (arrangement.monitor) stopConsole();
  state.closeAudioDocument();
}

export function showSource(id: number) {
  const s = useAppStore.getState();
  if (s.isProcessing) return;
  const source = session().library.get(id);
  if (!source) return;
  if (source.print && session().project.tracks.some((t) => t.id === source.print.track)) {
    void editOutput(source.print.track);
  } else {
    selectRecording(id);
    if (useStudio.getState().view === 'console') navigate('spectrogram');
  }
}

type TaskProgress = (fraction: number, demo?: DemoProgress) => void;
export async function task(label: string, run: (signal: AbortSignal, progress: TaskProgress) => Promise<void>) {
  const s = useAppStore.getState();
  if (s.isProcessing || useStudio.getState().busy) return;
  const controller = new AbortController();
  stopLiveInput();
  stopConsole();
  s.setIsProcessing(true);
  s.setProcessingWarning(null);
  set({ busy: { label, controller, progress: 0 }, popup: null });
  let percent = 0;
  let last: DemoProgress | undefined;
  try {
    await run(controller.signal, (progress, demo) => {
      const n = Math.round(progress * 100);
      // Don't re-render the workspace for every packet or analysis frame.
      if (controller.signal.aborted) return;
      if (
        n !== percent ||
        demo?.stage !== last?.stage ||
        demo?.archive !== last?.archive ||
        (demo && Math.round(demo.bytes / 1e5) !== Math.round((last?.bytes ?? 0) / 1e5))
      ) {
        percent = n;
        last = demo;
        set({ busy: { label, controller, progress: n, demo } });
      }
    });
  } catch (error) {
    if (!controller.signal.aborted) s.setProcessingWarning((error as Error).message || 'The operation failed.');
  } finally {
    set({ busy: undefined });
    s.setIsProcessing(false);
  }
}

export function liveRevision(id: string) {
  const { project, library } = session();
  return revisionOf(buildPlan(project, library, mixRate(), id), library, id);
}

// Render the same post-fader signal that feeds the next bus. On the first
// applied edit the graph swaps upstream routes for this document. Undoing
// back to the source automatically restores live routing.
export async function editOutput(id: string, refresh = false, stayInConsole = false) {
  const app = useAppStore.getState();
  if (app.isProcessing) return;
  // A live output may be opened directly from the mixer, bypassing the
  // file menu. Finish the automation pass before deciding whether the
  // existing print is current or capturing a project for the new render.
  if (session().monitor) stopConsole();
  const { project, library, duration } = session();
  const channel = project.tracks.find((t) => t.id === id);
  if (!channel || channel.kind === 'audio') return;
  const old = printFor(channel, library);
  const doc = old && (app.recordings.find((r) => r.id === old.id)?.parked ?? app);
  const keep =
    old &&
    (doc.audioHistory.length > 1 ||
      old.print.edited ||
      old.version !== old.print.base ||
      (!!channel.warp && !channel.instrument));
  if (old && !refresh && (keep || !duration || old.print.revision === liveRevision(id))) {
    if (stayInConsole) return;
    selectRecording(old.id);
    if (useStudio.getState().view !== 'spectrogram') set({ view: 'spectrogram', consoleMeters: false });
    stopConsole();
    return;
  }
  if (!duration) {
    app.setProcessingWarning('Place audio on the timeline before opening an output.');
    return;
  }
  if (
    keep &&
    !window.confirm('Replace the edited ' + channel.name + ' and its undo history with the current live mix?')
  )
    return;
  await task('Opening ' + channel.name, async (signal, step) => {
    const plan = buildPlan(project, library, mixRate(), id);
    const growing = new GrowingSpectrum();
    const result = await renderChannel(plan, library, id, signal, (p) => step(p * 0.8), undefined, growing);
    const audio = await analyze(result.audio, channel.name + '.wav', signal, (p) => step(0.8 + p * 0.2), growing);
    const revision = revisionOf(plan, library, id);
    signal.throwIfAborted();
    app.setIsProcessing(false);
    if (old) app.switchRecording(old.id);
    app.openFiles([{ audio, consolePrint: { track: id, base: audio.operation.id, revision } }], !!old);
    if (channel.edited || channel.live || (channel.warp && !channel.instrument))
      change(
        id,
        { edited: undefined, live: false, ...(!channel.instrument && { warp: undefined }) },
        'Refresh live mix',
      );
    if (!stayInConsole) set({ view: 'spectrogram', consoleMeters: false });
  });
}

export function newSession() {
  const s = useAppStore.getState();
  if (s.isProcessing || recordingPhase(transport().phase)) return;
  if (
    (session().dirty || s.recordings.length || session().project.tracks.length > 1) &&
    !window.confirm('Close all recordings and clear the Console? Save the session first to keep your work.')
  )
    return;
  stopLiveInput();
  stopConsole();
  s.closeAll();
  levels.clear();
  clearProject();
  seek(0);
  popup(null);
}

export function saveSession(title: string, template = false) {
  return task('Saving session', async (signal, step) => {
    const { project, library } = session();
    const { archive } = await import('./project');
    const blob = await archive(project, library, title, signal, step, template);
    signal.throwIfAborted();
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = title.replace(/[<>:"/\\|?*]/g, '-') + (template ? ' - Mixer.xpectrum' : '.xpectrum');
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
    if (!template && session().project === project && session().library === library)
      setSession({ dirty: false, title });
  });
}
function installSession({ title, project, imports }: OpenedSession, position = 0) {
  const s = useAppStore.getState();
  s.setIsProcessing(false);
  s.closeAll();
  levels.clear();
  s.openFiles(imports);
  restoreProject(project, title);
  seek(position);
  navigate('console');
}

export async function openSession(file: File) {
  if (
    (session().library.size || session().dirty) &&
    !window.confirm('Replace the current session, including any unsaved edits?')
  )
    return;
  await task('Opening session', async (signal, step) => {
    const { readArchive } = await import('./project');
    const next = await readArchive(file, signal, step);
    signal.throwIfAborted();
    installSession(next);
  });
}

export function sessionReady({ phase, midi, recovery }: ReturnType<typeof transport>) {
  return (phase === 'idle' || phase === 'paused') && !midi && !recovery.length;
}

export async function createFromTemplate(recipe: SessionTemplate, title: string, bpm: number, pattern: boolean) {
  const current = session();
  const app = useAppStore.getState();
  if (!title.trim() || !sessionReady(transport()) || app.isProcessing) return false;
  if (
    (!isEmptySession(current) || app.recordings.length) &&
    !window.confirm(
      'Replace the current session with “' + title.trim() + '”? Unsaved edits and recordings will be lost.',
    )
  )
    return false;
  let installed = false;
  await task('Creating session', async (signal, step) => {
    const { buildTemplate } = await import('./templates');
    step(0.2);
    const project = await buildTemplate(recipe, bpm, pattern, signal);
    signal.throwIfAborted();
    if (session().project !== current.project || session().library !== current.library || !sessionReady(transport()))
      throw Error('The session changed while preparing the template. Your current work has been kept.');
    installSession({ project, title: title.trim(), imports: [] });
    setSession({ dirty: true });
    installed = true;
  });
  return installed;
}

export async function openDemo(entry?: DemoEntrance) {
  const available = () =>
    isEmptySession(session()) && !useAppStore.getState().recordings.length && sessionReady(transport());
  if (!available()) return;
  await task('Opening demo', async (signal, step) => {
    try {
      const next = await loadDemo(signal, step);
      // Let the status and a pending Cancel reach the UI before installing all tracks.
      await new Promise((resolve) => setTimeout(resolve, 0));
      signal.throwIfAborted();
      // An instrument, take or edit can arrive while the request is in flight.
      if (!available()) throw Error('Open the demo in an empty session. Your current work has been kept.');
      installSession(next, entry ? entranceTime(next.project, entry) : 0);
    } catch (error) {
      // A cancelled transfer can already have rendered some stretched
      // audio. No library update will run the usual cache cleanup here.
      releaseWarps(session().library);
      throw error;
    }
  });
}
