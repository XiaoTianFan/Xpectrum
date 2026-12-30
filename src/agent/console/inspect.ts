import { pulse } from '../../lib/console/tempo';
import type { Args } from '../catalog';
import { version } from '../spec';
import { read, instrument, findTrack, reviewInfo, validRange } from './context';
import { session, trackView, recorder } from '../../lib/console/session';
import { useStudio } from '../../lib/console/actions';
import { modeFor, monitorTrack } from '../../lib/console/automationRecorder';
import { transport, levels } from '../../lib/console/transport';
import { usePauseMode } from '../../lib/pauseMode';
import { performanceState } from '../../lib/console/midiPerformance';
import { phraseDefault, phraseOrders } from '../../lib/console/slicePhrase';
import { automationInfo, heldGestures } from './performance';
import { auditions } from './keys';
import { check, type Job } from '../jobs';
import { liveCatalog, resolveKey } from './parameters';
import { readingAt, parameterLabel } from '../../lib/console/automation';
import { desk } from '../../components/console/desk';
import { laneOrder, parentOf } from '../../lib/console/folderOrder';
import { displayedTracks } from '../../lib/console/trackLayout';
import { editedSource, printFor, stripFor, clipLength } from '../../lib/console/model';
import { insertIds, insertNames, resolveInsert } from '../../lib/console/rack';
import { performedNotes, starterNames, grids } from '../../lib/console/midiDevices';
import { scaleTitles, chordTitles } from '../../lib/console/midiLanes';
import { instrumentPresets, instrumentName } from '../../lib/console/instrument';
import { sampleNames } from '../../lib/console/sampleBank';
import { samplerPresets, modes, loops, triggers, layering, mappings } from '../../lib/console/sampler';
import { parts, bassStyles, drumStyles, cymbalChoices, ghostLevels, contours } from '../../lib/console/sparksTypes';
import { traditions, endings, colours, patterns } from '../../lib/console/progression';

export function presets() {
  return {
    automation: automationInfo,
    phrase: { defaults: phraseDefault, orders: phraseOrders, divisions: grids, targets: ['sequence', 'original'] },
    synth: instrumentPresets.map(({ id, name, group }) => ({ id, name, group })),
    sampler: { sounds: sampleNames, presets: samplerPresets, modes, loops, triggers, layering, mappings },
    sequence: { presets: starterNames, divisions: grids },
    sparks: { parts, bassStyles, drumStyles, cymbalChoices, ghostLevels, contours },
    scales: scaleTitles,
    chords: chordTitles,
    progression: { styles: traditions, endings, colours, patterns },
    inserts: insertNames,
  };
}
export function playback() {
  const t = transport();
  const position = recorder.position();
  return {
    pauseMode: usePauseMode.getState(),
    playbackId: position?.playbackId,
    clock: position,
    rolling: !!position,
    phase: t.phase,
    seconds: t.seconds,
    volumeDb: t.volume,
    rate: t.rate,
    midiRecording: t.midi,
    automationPending: !!session().monitor,
  };
}
function meter(id: string) {
  const peak = levels.get(id);
  if (!peak) return;
  const db = (v: number) => (v > 0 ? 20 * Math.log10(v) : null);
  return { ...peak, leftDbfs: db(peak.left), rightDbfs: db(peak.right) };
}

// A control-surface read should never unpack a session, materialize a
// pending envelope, or copy clips, sample maps or piano-roll events.
export function monitor(a: Args<'console_monitor'>, job: Job) {
  const c = read(a);
  const s = session();
  const position = playback();
  check(
    !a.ifPlaybackId || a.ifPlaybackId === position.playbackId,
    'Playback changed. Read console_state before continuing.',
    'STALE_PLAYBACK',
  );
  const at = position.clock?.time ?? position.seconds;
  const held = heldGestures(job.connection);
  const query: typeof a.channels =
    a.channels ??
    Array.from(new Set([s.track, ...Object.keys(s.writing), 'master'].filter(Boolean)), (track) => ({ track }));
  const checked = new Set<string>();
  const channels = query.map(({ track, keys }) => {
    const source = findTrack(c, track);
    const id = source.id;
    check(!checked.has(id), 'Choose each channel once.');
    checked.add(id);
    const t = monitorTrack(s, id) ?? source;
    const base = stripFor(source, c.library);
    const strip = stripFor(t, c.library);
    const writing = s.writing[id] ?? [];
    const seen = new Set<string>();
    const selected = keys ?? [...new Set(['gain', 'pan', ...writing])];
    const catalog = selected.length ? liveCatalog(source, base) : undefined;
    const controls = selected.map((input) => {
      const key = resolveKey(c, input);
      const p = catalog.get(key);
      check(p && !seen.has(key), 'Unknown or duplicate control ' + key + '. Use console_parameters.');
      seen.add(key);
      const owner = recorder.owner(id, key);
      const { current, sampledAt } = readingAt(t, strip, p, pulse(c.project), at);
      return {
        key,
        current,
        display: parameterLabel(p, current),
        sampledAt,
        pending: strip.curves[key] !== base.curves[key],
        heldBy: owner ? (held.has(owner) ? 'self' : 'other') : undefined,
      };
    });
    return { track: id, automationMode: modeFor(s, id), writing, peak: s.rolling ? meter(id) : undefined, controls };
  });
  return {
    revision: c.revision,
    transport: position,
    at,
    channels,
    gestures: Array.from(held.values()),
    auditions: auditions(job.connection),
  };
}
export function focus() {
  const s = session();
  const { view, consoleMeters } = useStudio.getState();
  const {
    bottom,
    pane,
    keys,
    grid,
    follow,
    zoom,
    device,
    inspector,
    rowHeight,
    railWidth,
    keysHeight,
    ratio,
    showOutputs,
    regionTool,
    multiple,
    detail,
    selectedMarker,
    loopDialog,
  } = desk();
  const keyboard = performanceState();
  const clip = detail && s.project.clips.find((c) => c.id === detail);
  const marker = selectedMarker && s.project.markers.find((m) => m.id === selectedMarker);
  const panel = clip
    ? 'clip'
    : marker
      ? 'marker'
      : loopDialog && s.project.range
        ? 'range'
        : device
          ? device.unit === 'melody'
            ? 'sparks'
            : device.unit
          : inspector
            ? inspector.section === 'Inserts'
              ? (inspector.insert ?? 'eq')
              : inspector.section === 'Automation'
                ? 'points'
                : inspector.section.toLowerCase()
            : undefined;
  const panelTrack = clip?.track ?? device?.id ?? inspector?.id;
  const track = s.project.tracks.find((t) => t.id === s.track);
  return {
    view: view === 'spectrogram' ? 'editor' : view === 'metering' ? 'meters' : view,
    consoleMeters,
    monitorTrack: s.listen,
    rowHeight: rowHeight ?? null,
    railWidth: railWidth ?? null,
    keysHeight: keysHeight ?? null,
    timelineRatio: ratio,
    showOutputs,
    regionTool,
    multiple,
    keyboard: {
      ...keyboard.wheels,
      velocity: keyboard.velocity,
      typing: keyboard.keyboard,
      sustain: keyboard.sustain,
      keyPosition: keyboard.keyPosition,
      drumBase: keyboard.drumBase,
      padPage: keyboard.padPage,
    },
    stretchTool: s.laneTools[s.track]?.drawing ?? 'point',
    stretchClip: s.laneTools[s.track]?.stretchClip,
    track: s.track,
    ...(view === 'console' &&
      panel &&
      (marker || panel === 'range' || s.project.tracks.some((t) => t.id === panelTrack)) && {
        panel,
        panelTrack,
        marker: marker?.id,
        clip: clip?.id,
      }),
    clipIds: s.selected,
    region: s.region,
    automationMode: modeFor(s, s.track),
    trackMode: track && trackView(track, s.laneTools),
    lane: s.automation[s.track],
    laneTool: s.laneTools[s.track]?.automationTool ?? 'point',
    points: s.pointSelection,
    grid,
    follow,
    zoom,
    pane: bottom,
    layout: pane,
    keys: !!track?.instrument && keys,
  };
}
export function state(a: Args<'console_state'>) {
  const c = read(a);
  const { project: p, library } = c;
  const s = session();
  const selected = a.track ? findTrack(c, a.track) : undefined;
  const media = Array.from(library.values(), ({ id, name, buffer, video, print }) => ({
    id,
    name,
    rate: buffer.sampleRate,
    channels: buffer.numberOfChannels,
    duration: buffer.duration,
    video: !!video,
    printOf: print?.track,
  }));
  const clips = selected ? p.clips.filter((x) => x.track === selected.id) : p.clips;
  const tracks = displayedTracks(p).map((t, i) => {
    const strip = stripFor(t, library),
      instr = t.instrument,
      d = t.midiDevices;
    const sample = instr?.sample;
    const monitor = !c.previewId && monitorTrack(s, t.id);
    const live = monitor && stripFor(monitor, library);
    const peak = !c.previewId && s.rolling && meter(t.id);
    return {
      id: t.id,
      index: i + 1,
      heightScale: p.trackSizes?.[t.id] ?? 1,
      followTempo: t.followTempo,
      folder: parentOf(p, t.id)?.id,
      kind: t.kind,
      name: t.name,
      color: t.color,
      source: t.source,
      channels: t.channels ?? 2,
      output: t.output || null,
      sends: t.sends,
      mute: t.mute,
      solo: t.solo,
      armed: t.armed,
      live: t.live,
      gain: strip.gain,
      pan: strip.pan,
      invert: strip.invert,
      insertOrder: strip.fx.order ?? insertIds,
      print: printFor(t, library)?.id,
      usingPrint: !!editedSource(t, library),
      automationMode: modeFor(s, t.id),
      ...(peak && { peak }),
      pendingLanes:
        live && live !== strip ? Object.keys(live.curves).filter((k) => live.curves[k] !== strip.curves[k]) : [],
      trackMode: trackView(t, s.laneTools),
      lane: s.automation[t.id],
      writing: s.writing[t.id] ?? [],
      activeLanes: Object.keys(strip.curves).filter((k) => strip.curves[k]?.length),
      disabledLanes: Object.keys(strip.bypassed ?? {}),
      instrument: instr && (instr.sampler ? 'sampler' : 'synth'),
      preset: instr?.sampler?.preset ?? instr?.patch.preset,
      sound: instr && instrumentName(instr),
      notes: instr?.notes.length,
      recorded: instr && (d?.recorded ?? true),
      devices:
        instr &&
        [
          d?.sequence && 'sequence',
          d?.melody && 'sparks',
          d?.chords && (d.chords.mode === 'progression' ? 'progression' : 'chords'),
        ].filter(Boolean),
      ...(t === selected && {
        settings: {
          inserts: resolveInsert(strip.fx),
          patch: instr?.sampler ?? instr?.patch,
          sample: sample && {
            name: sample.name,
            rate: sample.rate,
            channels: sample.channels,
            frames: sample.frames,
            duration: sample.frames / sample.rate,
          },
          midi: d && { recorded: d.recorded, sequence: d.sequence, sparks: d.melody, chords: d.chords },
          stretch: t.warp,
        },
      }),
    };
  });
  return {
    revision: c.revision,
    previewId: c.previewId,
    review: reviewInfo(),
    apiVersion: version,
    title: s.title,
    duration: c.duration,
    media,
    tracks,
    clips: clips.slice(a.offset, a.offset + a.limit).map(({ warp, ...x }) => ({
      ...x,
      duration: clipLength({ ...x, warp }, c.library),
      stretch: a.track ? warp : warp && { mode: warp.mode, percent: warp.percent },
    })),
    total: clips.length,
    offset: a.offset,
    aliases: Object.fromEntries(c.aliases),
    timeline: {
      order: laneOrder(p),
      folders: p.folders,
      bpm: p.bpm,
      tempo: p.tempo,
      tempoVisible: !!p.tempo && !p.tempoHidden,
      beats: p.beats,
      snap: p.snap,
      click: p.click,
      loop: p.loop,
      range: p.range,
      tail: p.tail,
      markers: p.markers,
      videos:
        p.videos?.map(({ source, start, offset, length, enabled, duration, heightScale }) => ({
          heightScale: heightScale ?? 1,
          source,
          start,
          offset,
          length,
          enabled,
          duration,
        })) ?? [],
    },
    history: { undo: s.before.at(-1)?.label ?? null, redo: s.after.at(-1)?.label ?? null },
    focus: focus(),
    transport: playback(),
  };
}

export function notes(a: Args<'console_notes'>) {
  const c = read(a);
  const t = instrument(c, a.track);
  const all = a.performed ? performedNotes(t, c.project) : t.instrument.notes;
  if (a.range) validRange(a.range);
  const notes = a.range ? all.filter((n) => n.start < a.range.end && n.start + n.duration > a.range.start) : all;
  return {
    revision: c.revision,
    previewId: c.previewId,
    track: t.id,
    performed: a.performed,
    capturedAt: c.capturedAt,
    notes: notes.slice(a.offset, a.offset + a.limit),
    offset: a.offset,
    total: notes.length,
  };
}
