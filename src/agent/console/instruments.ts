import { check, type Job } from '../jobs';
import { findClip, findSource, instrument, setTrack, supplied, validRange, type Context } from './context';
import type { Op } from './schema';
import { clipLength, clamp, type Track } from '../../lib/console/model';
import { instrumentPresets, newInstrument, type InstrumentState } from '../../lib/console/instrument';
import { omitLanes } from '../../lib/console/midiLanes';
import {
  sliceAt,
  samplerPreset,
  samplerPresets,
  sampleRange,
  maxSampleSeconds,
  type SamplerPatch,
} from '../../lib/console/sampler';
import { sampler as samplerSchema } from '../../lib/console/instrumentSchema';
import { loadSound, sampleJob } from '../../lib/console/sampleJobs';
import { capturePlanes, captureSample } from '../../lib/console/sampleImport';
import { cutDefaults, sampleCuts } from '../../lib/console/sampleAnalysis';
import type { Piece } from '../../lib/console/sampleAssembly';

function preset(id: string) {
  check(Object.hasOwn(samplerPresets, id), 'Unknown sampler preset. Use console_presets.');
  return id as SamplerPatch['preset'];
}
export async function patch(
  kind: 'synth' | 'sampler',
  a: Pick<Op<'instrument'>, 'preset' | 'sample'>,
  job: Job,
  old?: InstrumentState,
) {
  const { sample, preset: id } = a;
  if (kind === 'synth') {
    check(!sample, 'Sample applies to samplers.');
    check(!id || instrumentPresets.some((p) => p.id === id), 'Unknown synthesizer preset. Use console_presets.');
    const base = newInstrument(id);
    return { ...base, notes: old?.notes ?? base.notes };
  }
  const instrument = old ?? newInstrument();
  const sound =
    instrument.sampler && !sample
      ? { sampler: instrument.sampler, sample: instrument.sample }
      : await loadSound(sample ?? 'glass', job.signal);
  const sampler = id ? samplerPreset(preset(id), sound.sample, sound.sampler) : sound.sampler;
  return { ...instrument, ...sound, sampler };
}
export function replaceInstrument(c: Context, t: Track, instr: InstrumentState) {
  const prefix = instr.sampler ? 'synth.' : 'sampler.';
  const switched = !!t.instrument.sampler !== !!instr.sampler;
  setTrack(c, t, {
    instrument: instr,
    ...(switched && { mix: omitLanes(t.mix, prefix), ...(t.edited && { edited: omitLanes(t.edited, prefix) }) }),
  });
  return {
    track: t.id,
    summary:
      t.name +
      ' · ' +
      (instr.sampler ? 'Sampler · ' + (instr.sample?.name ?? instr.sampler.preset) : 'Synth · ' + instr.patch.preset),
  };
}

type Sample = Op<'sample'>;
function source(c: Context, a: Pick<Sample, 'source' | 'clip' | 'range'>) {
  check((a.source !== undefined) !== !!a.clip, 'Specify one source or clip.');
  const clip = a.clip ? findClip(c, a.clip) : undefined;
  const src = findSource(c, clip?.source ?? a.source);
  const pcm = src.buffer;
  const time = clip ? clipLength(clip, c.library) : pcm.duration;
  const { start, end } = validRange(a.range ?? { start: 0, end: time });
  check(
    end <= time + 1 / pcm.sampleRate && end - start <= maxSampleSeconds,
    'Select up to 120 seconds within the clip or source.',
  );
  return { input: { name: src.name, pcm, clip, library: c.library }, start, length: end - start };
}
async function assemble(c: Context, a: Sample, job: Job) {
  check(!a.clip && a.source === undefined && !a.range && a.mode !== 'keys', 'Use pieces with zones or slices.');
  const tracks = a.pieces.map((p) => source(c, p));
  check(tracks.reduce((n, t) => n + t.length, 0) <= maxSampleSeconds, 'The combined sample must fit in 120 seconds.');
  const pieces: Piece[] = [];
  for (const [i, t] of tracks.entries())
    pieces.push(
      await capturePlanes(t.input, t.start, t.length, job.signal, (f) =>
        job.update((0.6 * (i + f)) / tracks.length, 'Capture pieces'),
      ),
    );
  const mode = a.mode ?? 'zones';
  job.update(0.65, 'Combine pieces');
  const { sample, slices } = await sampleJob(
    { kind: 'assemble', name: 'Combined sounds', pieces, mode, roots: a.roots ?? 'listen' },
    job.signal,
  );
  return { sample, sampler: { ...samplerPreset(mode === 'zones' ? 'mapped' : 'pads', sample), slices } };
}
export async function configureSample(c: Context, a: Sample, job: Job) {
  const t = instrument(c, a.track);
  const { track, op, mode, mapping, layers, base, root, ...opts } = a;
  check(
    a.mode || a.mapping || a.layers || base !== undefined || root !== undefined || supplied(opts),
    'Specify sample settings.',
  );
  check(!a.roots || a.pieces, 'roots applies to pieces.');
  let { sample, sampler: p } = t.instrument;
  if (a.pieces) ({ sample, sampler: p } = await assemble(c, a, job));
  else if (a.source !== undefined || a.clip) {
    const part = source(c, a);
    sample = await captureSample(part.input, part.start, part.length, job.signal, (f) =>
      job.update(f * 0.6, 'Capture sample'),
    );
    p = samplerPreset('clean', sample);
  } else check(!a.range, 'Use window for an existing sample.');
  check(sample && p, 'Choose a sampler, capture an Editor source or specify a clip.');
  if (a.preset) p = samplerPreset(preset(a.preset), sample, p);
  const { planes, rate, frames } = sample;
  const frame = (v: number) => Math.round(v * rate);
  if (a.window) {
    const { start, end } = validRange(a.window);
    check(frame(start) < frame(end) && frame(end) <= frames, 'Invalid sample window.');
    p = sampleRange(p, frame(start), frame(end));
  }
  if (a.loopWindow) {
    const { start, end } = validRange(a.loopWindow);
    p = { ...p, loopIn: frame(start), loopOut: frame(end) };
  }
  p = {
    ...p,
    mode: mode ?? (a.pads || a.slice ? 'slices' : p.mode),
    mapping: mapping ?? p.mapping,
    layers: layers ?? p.layers,
    base: base ?? p.base,
    root: root ?? p.root,
  };
  check(!a.slice || !a.pads, 'Choose automatic slicing or manual pads.');
  if (a.pads) p.slices = a.pads.map(({ time, ...options }) => ({ ...sliceAt(frame(time)), ...options }));
  const { start, end } = p;
  const inspect = () => sampleJob({ kind: 'inspect', planes, rate, start, end }, job.signal);
  if (a.slice) {
    job.update(0.7, 'Detect slice boundaries');
    const info = ['transients', 'silence'].includes(a.slice.method) ? await inspect() : undefined;
    p.slices = sampleCuts(sample, p, { ...cutDefaults, ...a.slice }, c.project.bpm, info);
  }
  check(
    samplerSchema.safeParse(p).success,
    'Check sampler settings. Pads must begin at the window start and ascend within it. Keep the loop inside the window.',
  );
  let tuned = 0;
  if (a.detectRoot) {
    job.update(0.86, 'Estimate pitch');
    if (p.mode === 'zones') {
      const edges = [...p.slices.map((s) => s.frame), p.end];
      const roots = await sampleJob({ kind: 'roots', planes, rate, edges }, job.signal);
      tuned = roots.filter(Boolean).length;
      p.slices = p.slices.map((v, i) => (roots[i] ? { ...v, ...roots[i] } : v));
    } else {
      const { hz } = await inspect();
      if (hz) {
        p.root = clamp(Math.round(69 + 12 * Math.log2(hz / 440)), 0, 127);
        tuned = 1;
      }
    }
  }
  return {
    ...replaceInstrument(c, t, { ...t.instrument, sample, sampler: p }),
    slices: p.slices.length,
    root: p.root,
    tuned,
  };
}
