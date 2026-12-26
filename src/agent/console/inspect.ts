import type { Args } from '../catalog';
import { read, instrument, findTrack, reviewInfo, validRange } from './context';
import { session, trackView } from '../../lib/console/session';
import { useStudio } from '../../lib/console/actions';
import { modeFor } from '../../lib/console/automationRecorder';
import { transport } from '../../lib/console/transport';
import { desk } from '../../components/console/desk';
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
  return {
    phase: t.phase,
    seconds: t.seconds,
    volumeDb: t.volume,
    rate: t.rate,
    midiRecording: t.midi,
    automationPending: !!session().monitor,
  };
}
export function focus() {
  const s = session();
  const { view, consoleMeters } = useStudio.getState();
  const { bottom, pane, keys, grid, follow, zoom, device, inspector } = desk();
  const panel = device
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
  const panelTrack = device?.id ?? inspector?.id;
  const track = s.project.tracks.find((t) => t.id === s.track);
  return {
    view: view === 'spectrogram' ? 'editor' : view === 'metering' ? 'meters' : view,
    consoleMeters,
    track: s.track,
    ...(view === 'console' && panel && s.project.tracks.some((t) => t.id === panelTrack) && { panel, panelTrack }),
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
    return {
      id: t.id,
      index: i + 1,
      heightScale: p.trackSizes?.[t.id] ?? 1,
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
      bpm: p.bpm,
      beats: p.beats,
      snap: p.snap,
      click: p.click,
      loop: p.loop,
      range: p.range,
      tail: p.tail,
      markers: p.markers,
      videos:
        p.videos?.map(({ source, start, offset, length, enabled, duration }) => ({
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
    notes: notes.slice(a.offset, a.offset + a.limit),
    offset: a.offset,
    total: notes.length,
  };
}
