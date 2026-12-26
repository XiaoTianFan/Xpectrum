import type { Args } from '../catalog';
import { check, type Job } from '../jobs';
import { recorder, session, setSession, setLaneTools } from '../../lib/console/session';
import { navigate, onConsole, useStudio } from '../../lib/console/actions';
import { transport, seek, setVolume, stopConsole, toggleConsole, useTransport } from '../../lib/console/transport';
import { focusPoints } from '../../components/console/automationEdit';
import { adjust, automate, chooseTrackView, zoom, inspect, editDevicePanel } from '../../components/console/desk';
import { editable, read, findClip, findTrack, validRange, guard, liveRevision, only } from './context';
import { focus, playback } from './inspect';
import { modeFor } from '../../lib/console/automationRecorder';
import { findParameter, liveValues } from './parameters';

export function view(a: Args<'console_view'>) {
  editable(false, a.view !== 'editor');
  const c = read(a);
  if (a.view !== 'console') {
    only(a, 'view', 'ifConsoleRevision');
    navigate(a.view === 'editor' ? 'spectrogram' : 'metering', true);
  } else {
    const x = a.clip ? findClip(c, a.clip) : undefined;
    const t = findTrack(c, a.track ?? x?.track ?? session().track);
    const id = t.id;
    const panel = a.panel;
    const unit = panel === 'sparks' ? 'melody' : panel;
    if (panel) {
      check(
        !document.querySelector('dialog[open]:not([data-lane-track])'),
        'Finish the open dialog before showing another panel.',
        'BUSY',
      );
      if (panel === 'sends') check(t.kind !== 'master', 'Master has no sends.');
      if (unit === 'instrument') check(!!t.instrument, 'Select an instrument track.');
      if (unit === 'sequence' || unit === 'melody' || unit === 'chords')
        check(!!t.instrument && !!t.midiDevices?.[unit], 'Install this MIDI device on the track first.');
    }
    check(!x || x.track === id, 'Choose the track that owns this clip.');
    check(!(a.pane === 'piano' || a.keys) || !!t.instrument, 'Piano roll and keys require an instrument.');
    check(!(a.region && (a.clip || a.lane)) && !(a.clip && a.lane), 'Choose one region, clip or parameter lane.');
    check(!a.lane || !a.trackMode || a.trackMode === 'automation', 'Lanes require automation mode.');
    check(!(a.layout === 'timeline' && (a.pane || a.keys)), 'Show the lower pane to view its controls.');
    check(!(a.layout === 'mixer' && (a.lane || a.region || a.trackMode)), 'Show the timeline to edit a lane.');
    check(!(a.laneTool || a.points) || a.lane, 'Specify a lane for points or a drawing tool.');
    check(
      !a.points || !a.laneTool || ['point', 'select'].includes(a.laneTool),
      'Use point or select for a point selection.',
    );
    const parameter = a.lane && findParameter(c, t, a.lane);
    if (a.points) validRange(a.points);
    const region = a.region && { ...validRange(a.region), tracks: a.region.tracks.map((k) => findTrack(c, k).id) };
    navigate('console');
    if (panel === 'close') adjust({ inspector: undefined, device: undefined });
    if (a.track || x || region || (panel && panel !== 'close' && id !== session().track))
      setSession({ track: id, selected: x ? [x.id] : [], region, pointSelection: undefined });
    if (a.trackMode) chooseTrackView(id, a.trackMode);
    if (a.trackMode === 'stretch' && x) setLaneTools(id, { stretchClip: x.id });
    if (parameter) {
      automate(id, parameter.key);
      if (a.laneTool || a.points) setLaneTools(id, { automationTool: a.laneTool ?? 'select' });
      if (a.points) focusPoints({ track: id, key: parameter.key, ...a.points });
    }
    if (a.zoom !== undefined) zoom(a.zoom);
    adjust({
      reveal: id,
      ...(a.pane && { bottom: a.pane, pane: 'both' }),
      ...(a.keys !== undefined && { keys: a.keys, pane: 'both' }),
      ...(a.layout && { pane: a.layout }),
      ...(a.follow !== undefined && { follow: a.follow }),
      ...(a.grid && { grid: a.grid }),
      ...(region && { regionTool: true }),
      ...((t.kind === 'aux' || t.kind === 'bus' || t.kind === 'master') && { showOutputs: true }),
    });
    if (unit === 'instrument' || unit === 'sequence' || unit === 'melody' || unit === 'chords')
      editDevicePanel(id, unit);
    else if (unit === 'channel' || unit === 'sends' || unit === 'points')
      inspect(id, unit === 'channel' ? 'Channel' : unit === 'sends' ? 'Sends' : 'Automation');
    else if (unit && unit !== 'close') inspect(id, 'Inserts', unit);
  }
  return { revision: liveRevision(), focus: focus() };
}
function waitForPlayback(signal: AbortSignal) {
  if (transport().phase !== 'preparing') return;
  return new Promise<void>((resolve, reject) => {
    const done = () => {
      unsubscribe();
      signal.removeEventListener('abort', abort);
      clearTimeout(timer);
    };
    const abort = () => {
      done();
      stopConsole();
      reject(signal.reason);
    };
    const unsubscribe = useTransport.subscribe((s) => {
      if (s.phase === 'preparing') return;
      done();
      resolve();
    });
    const timer = setTimeout(() => {
      done();
      resolve();
    }, 5000);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
  });
}
export async function control(a: Args<'console_transport'>, job: Job) {
  editable(true);
  guard(a.ifConsoleRevision);
  if (a.action === 'mode' || a.action === 'adjust') {
    only(a, 'action', 'ifConsoleRevision', 'track', a.action === 'mode' ? 'automationMode' : 'values');
    check(a.track, 'Specify a track.');
    const c = read(a);
    const t = findTrack(c, a.track);
    if (a.action === 'mode') {
      check(a.automationMode, 'Specify automationMode.');
      recorder.mode(t.id, a.automationMode);
    } else {
      const values = liveValues(c, t, a.values);
      check(
        recorder.input(t.id, values),
        'Start Console playback in Touch, Latch or Write before adjusting a control.',
      );
    }
    return { revision: liveRevision(), transport: playback() };
  }
  only(a, 'action', 'ifConsoleRevision', 'volumeDb', 'at', 'allowWrite');
  check(a.allowWrite === undefined || a.action === 'play', 'Specify allowWrite only with play.');
  check((a.action === 'volume') === (a.volumeDb !== undefined), 'Specify volumeDb only with volume.');
  check(a.at === undefined || a.action === 'play' || a.action === 'seek', 'Specify at only with play or seek.');
  if (a.action === 'volume') setVolume(a.volumeDb);
  else if (a.action === 'stop') stopConsole(true);
  else if (a.action === 'pause') {
    if (transport().phase === 'playing') toggleConsole();
  } else {
    check(a.action === 'play' || a.at !== undefined, 'Specify seek time.');
    check(a.at === undefined || a.at <= session().duration, 'Choose a time inside the Console duration.');
    if (a.action === 'play') {
      const state = session();
      check(
        transport().phase === 'playing' ||
          a.allowWrite ||
          !state.project.tracks.some((t) => modeFor(state, t.id) === 'write'),
        'A track is in Write. Set allowWrite to authorize overwriting active automation or change its mode.',
      );
      check(session().duration > 0, 'Place audio or MIDI on the timeline first.');
      if (!onConsole(useStudio.getState())) navigate('console');
    }
    if (a.at !== undefined) seek(a.at);
    if (a.action === 'play' && transport().phase !== 'playing') {
      toggleConsole();
      await waitForPlayback(job.signal);
      if (transport().phase === 'idle' && transport().error) check(false, transport().error, 'PLAYBACK_UNAVAILABLE');
    }
  }
  return { revision: liveRevision(), transport: playback() };
}
