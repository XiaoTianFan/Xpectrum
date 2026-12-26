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
import { findParameter } from './parameters';
import { arm, perform } from './performance';
import { playKeys } from './keys';
import { setPauseMode } from '../../lib/pauseMode';
import { stripFor } from '../../lib/console/model';
import { firstPoint } from '../../lib/console/pointOps';
import { performanceUpdate, sustainLocal, releaseKeys, playWheel } from '../../lib/console/midiPerformance';

export function view(a: Args<'console_view'>) {
  editable(false, a.view !== 'editor');
  const c = read(a);
  if (a.view !== 'console') {
    only(a, 'view', 'ifConsoleRevision', ...(a.view === 'meters' ? ['monitorTrack'] : []));
    if (a.monitorTrack) setSession({ listen: findTrack(c, a.monitorTrack).id });
    navigate(a.view === 'editor' ? 'spectrogram' : 'metering', true);
  } else {
    check(!a.clips || !a.clip, 'Select one clip or a list of clips.');
    const clips = a.clips?.map((id) => findClip(c, id));
    check(!clips || new Set(clips.map((clip) => clip.id)).size === clips.length, 'Choose each clip once.');
    const x = a.clip ? findClip(c, a.clip) : clips?.[0];
    const t = findTrack(c, a.track ?? x?.track ?? session().track);
    const listen = a.monitorTrack ? findTrack(c, a.monitorTrack).id : undefined;
    check(!a.clearSelection || !(x || a.region || a.points), 'Choose a selection or clear it.');
    check(
      !a.stretchTool || (!a.lane && !a.region && (!a.trackMode || a.trackMode === 'stretch')),
      'Stretch tools require a stretch lane.',
    );
    check(!a.region || a.regionTool !== false, 'Cannot hide a selected region.');
    const keyboard = a.keyboard;
    if (keyboard?.padPage !== undefined) {
      const p = t.instrument?.sampler;
      check(p?.mode === 'slices' && keyboard.padPage * 16 < p.slices.length, 'Choose a mapped slice pad page.');
    }
    const id = t.id;
    const panel = a.panel;
    const unit = panel === 'sparks' ? 'melody' : panel;
    check((panel === 'marker') === !!a.marker, 'Specify a marker ID with the marker panel.');
    if (panel) {
      check(
        !document.querySelector('dialog[open]:not([data-lane-track]):not(.timeline-detail)'),
        'Finish the open dialog before showing another panel.',
        'BUSY',
      );
      if (panel === 'clip') check(a.clip && x, 'Choose a single clip to open its settings.');
      if (panel === 'range') check(c.project.range, 'Set a playback range first.');
      if (panel === 'marker')
        check(
          c.project.markers.some((m) => m.id === a.marker),
          'Unknown marker.',
          'NOT_FOUND',
        );
      if (panel === 'sends') check(t.kind !== 'master', 'Master has no sends.');
      if (unit === 'instrument') check(!!t.instrument, 'Select an instrument track.');
      if (unit === 'sequence' || unit === 'melody' || unit === 'chords')
        check(!!t.instrument && !!t.midiDevices?.[unit], 'Install this MIDI device on the track first.');
    }
    check(!x || x.track === id, 'Choose the track that owns this clip.');
    check(!(a.pane === 'piano' || a.keys || keyboard) || !!t.instrument, 'Piano roll and keys require an instrument.');
    check(!(a.region && (x || a.lane)) && !(x && a.lane), 'Choose one region, clip or parameter lane.');
    check(!a.lane || !a.trackMode || a.trackMode === 'automation', 'Lanes require automation mode.');
    check(!(a.layout === 'timeline' && (a.pane || a.keys)), 'Show the lower pane to view its controls.');
    check(
      !(a.layout === 'mixer' && (a.lane || a.region || a.trackMode || a.stretchTool)),
      'Show the timeline to edit a lane.',
    );
    check(!(a.laneTool || a.points) || a.lane, 'Specify a lane for points or a drawing tool.');
    check(
      !a.points || !a.laneTool || ['point', 'select'].includes(a.laneTool),
      'Use point or select for a point selection.',
    );
    const parameter = a.lane && findParameter(c, t, a.lane);
    if (a.points) {
      if (a.points.start !== a.points.end) validRange(a.points);
      else {
        const ps = stripFor(t, c.library).curves[parameter.key] ?? [];
        check(
          ps[firstPoint(ps, a.points.start)]?.time === a.points.start,
          'Choose an existing point on an active lane.',
        );
      }
    }
    const region = a.region && { ...validRange(a.region), tracks: a.region.tracks.map((k) => findTrack(c, k).id) };
    navigate('console');
    if (panel)
      adjust({
        inspector: undefined,
        device: undefined,
        detail: undefined,
        selectedMarker: undefined,
        loopDialog: false,
      });
    if (listen) setSession({ listen });
    if (a.track || x || region || a.clearSelection || (panel && panel !== 'close' && id !== session().track))
      setSession({
        track: id,
        selected: clips ? clips.map((clip) => clip.id) : x ? [x.id] : [],
        region,
        pointSelection: undefined,
      });
    if (a.trackMode || a.stretchTool) chooseTrackView(id, a.trackMode ?? 'stretch');
    if (a.stretchTool || (a.trackMode === 'stretch' && x))
      setLaneTools(id, { ...(x && { stretchClip: x.id }), ...(a.stretchTool && { drawing: a.stretchTool }) });
    if (keyboard) {
      const { sustain, typing, bend, modulation, ...settings } = keyboard;
      if (bend !== undefined) playWheel('bend', bend);
      if (modulation !== undefined) playWheel('modulation', modulation);
      if (typing === false) {
        releaseKeys('roll:pc:');
        releaseKeys('patch:pc:');
      }
      if (sustain !== undefined) sustainLocal(sustain);
      performanceUpdate({ ...settings, ...(typing !== undefined && { keyboard: typing }) });
    }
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
      ...(a.rowHeight !== undefined && { rowHeight: a.rowHeight ?? undefined }),
      ...(a.keysHeight !== undefined && { keysHeight: a.keysHeight ?? undefined }),
      ...(a.railWidth !== undefined && { railWidth: a.railWidth ?? undefined }),
      ...(a.timelineRatio !== undefined && { ratio: a.timelineRatio }),
      ...(a.multiple !== undefined && { multiple: a.multiple }),
      ...(a.clearSelection && { regionTool: false }),
      ...(a.regionTool !== undefined && { regionTool: a.regionTool }),
      ...(region && { regionTool: true }),
      ...((t.kind === 'aux' || t.kind === 'bus' || t.kind === 'master') && { showOutputs: true }),
      ...(a.showOutputs !== undefined && { showOutputs: a.showOutputs }),
    });
    if (unit === 'clip') adjust({ detail: x.id });
    else if (unit === 'marker') adjust({ selectedMarker: a.marker });
    else if (unit === 'range') adjust({ loopDialog: true });
    else if (unit === 'instrument' || unit === 'sequence' || unit === 'melody' || unit === 'chords')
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
    }, 20_000);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
  });
}
export async function control(a: Args<'console_transport'>, job: Job) {
  editable(true);
  guard(a.ifConsoleRevision);
  job.signal.throwIfAborted();
  job.connection?.throwIfAborted();
  if (a.ifPlaybackId)
    check(
      a.ifPlaybackId === recorder.position()?.playbackId,
      'Playback changed. Read console_state before continuing.',
      'STALE_PLAYBACK',
    );
  if (a.action === 'mode') return { ...arm(a, job), transport: playback() };
  if (a.action === 'keys' || a.action === 'expression') return { ...playKeys(a, job), transport: playback() };
  if (['adjust', 'begin', 'move', 'release'].includes(a.action)) return { ...perform(a, job), transport: playback() };
  if (a.action === 'pauseMode') {
    only(a, 'action', 'ifConsoleRevision', 'ifPlaybackId', 'pauseMode');
    check(a.pauseMode, 'Choose stay or return when pausing.');
    setPauseMode(a.pauseMode);
    return { revision: liveRevision(), transport: playback() };
  }
  only(a, 'action', 'ifConsoleRevision', 'ifPlaybackId', 'volumeDb', 'at', 'allowWrite');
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
      // Never return a successful play without a usable clock. The
      // output device has its own 8-second startup timeout.
      if (transport().phase === 'preparing') stopConsole();
      check(
        transport().phase === 'playing' && recorder.position(),
        transport().error || 'Console playback did not start. Use console_render for a local audition.',
        'PLAYBACK_UNAVAILABLE',
      );
    }
  }
  return { revision: liveRevision(), transport: playback() };
}
