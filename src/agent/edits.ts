import models, { simd } from 'virtual:stem-assets';
import { parts, flatMix, type StemModel } from '../lib/stems/mix';
import { separated, separationError, startSeparation, useSeparation } from '../lib/stems/session';
import { openStemTabs } from '../lib/stems/tabs';
import { effectRevision, processEffect, renderAmbience, learnedRoom, learnedBalance } from '../lib/processors/render';
import { prepareTexture, sourceTimes } from '../lib/processors/ambienceMatch';
import { gainRevision } from '../lib/gainEditCommand';
import { placementRevision } from '../lib/placement';
import { place, extent, region } from '../lib/dsp/region';
import type { PcmAudio } from '../lib/dsp/pcm';
import type { Args } from './catalog';
import { get, check, type Job } from './jobs';
import { stage, active, recording, state } from './session';
import { makeRegion } from './regions';
import { configure } from './recipes';

async function ensureStems(audio: PcmAudio, model: StemModel, job: Job) {
  if (separated(audio, model)) return;
  check(model !== 'scnet' || simd, 'Detail requires WebAssembly SIMD. Choose Lite or UMX.', 'UNSUPPORTED');
  check(!useSeparation.getState().job, 'Stem separation is busy.', 'BUSY');
  const cancel = () => useSeparation.getState().job?.cancel();
  const unsubscribe = useSeparation.subscribe(({ job: v }) => {
    if (v) job.update(0.7 * (v.fraction ?? 0), v.stage);
  });
  job.signal.addEventListener('abort', cancel, { once: true });
  try {
    await startSeparation(audio, model, models[model]);
    job.signal.throwIfAborted();
    check(separated(audio, model), separationError(audio, model) ?? 'Separation interrupted.', 'PROCESSING_FAILED');
  } finally {
    job.signal.removeEventListener('abort', cancel);
    unsubscribe();
  }
}
export async function separate(args: Args<'separate'>, job: Job) {
  const source = active();
  const { model, addTracks } = args;
  check(new Set(addTracks).size === addTracks.length, 'Duplicate stem.');
  await ensureStems(source.audioBuffer, model, job);
  check(active() === source, 'Track changed during separation.', 'STALE_REVISION');
  if (addTracks.length) {
    const mix = flatMix(model);
    const indices = addTracks.map((label) => parts.findIndex((p) => p.toLowerCase() === label));
    await openStemTabs(
      mix,
      indices,
      false,
      job.signal,
      (n) => job.update(0.7 + 0.3 * n, 'Creating stem recordings'),
      false,
    );
  }
  return { model, parts, added: addTracks, ...state() };
}

export function preview({ effect: recipe }: Args<'preview'>, job: Job) {
  return stage(job, async (source) => {
    const effect = await configure(recipe, source);
    const pcm = source.audioBuffer;
    if (effect.kind === 'stems') await ensureStems(pcm, effect.model, job);
    job.signal.throwIfAborted();
    const { signal } = job;
    const render = async () => {
      if (effect.kind === 'ambience') {
        const { source: reference, doc } = recording(effect.source);
        const spans = sourceTimes(
          reference.audioBuffer.length,
          effect.selection ? doc.selections : null,
          doc.selectionInverted,
        );
        check(spans.length, 'Select a range on the ambience source first.');
        const texture = await prepareTexture(reference.audioBuffer, spans, effect.threshold, pcm, {
          signal,
          update: (n) => job.update(n * 0.4, 'Learning ambience'),
        });
        return renderAmbience(
          texture,
          { audio: pcm, effect },
          { signal, update: (n) => job.update(0.4 + n * 0.35, 'Mixing ambience') },
        );
      }
      const start = effect.kind === 'stems' ? 0.7 : 0;
      return processEffect(pcm, effect, signal, (n) => job.update(start + n * (0.75 - start), effect.kind));
    };
    const result = await render();
    signal.throwIfAborted();
    const audio = await effectRevision(source, result, signal, (n) => job.update(n, 'Analyzing preview'));
    const report = {
      peakDb: 20 * Math.log10(result.peak),
      clippedSamples: result.overs,
      note: result.note,
      angles: result.angles,
      loudness: result.report,
      hardware: result.hardware,
      playback: result.playback,
      breaths: result.breaths?.slice(0, 512),
      room: effect.kind === 'dereverb' ? learnedRoom(pcm, effect.scope) : undefined,
      balance: effect.kind === 'mixing' ? learnedBalance(pcm) : undefined,
      delivery: result.delivery && {
        before: result.delivery.before,
        kbps: result.delivery.kbps,
        clipped: result.delivery.clipped,
      },
    };
    return { audio, options: { preserveSelections: true, warp: result.map }, report };
  });
}

export function gain(args: Args<'gain'>, job: Job) {
  return stage(job, async (source) => {
    const s = get();
    const all = args.scope === 'all';
    const regions = all ? [makeRegion({ type: 'time', start: 0, end: source.duration }, source)] : s.selections;
    check(regions.length, 'Select a region or explicitly request scope all.');
    check(args.channel !== 'right' || source.channels > 1, 'No right channel.');
    const audio = await gainRevision(
      source,
      regions,
      args.gainDb,
      args.hardness ?? s.hardness,
      args.channel,
      !all && s.selectionInverted,
      job,
    );
    check(audio, 'Selection does not cover any editable samples.');
    return {
      audio,
      options: { preserveSelections: true },
      report: { gainDb: args.gainDb, clippedSamples: audio.operation.clippedSamples },
    };
  });
}
export function placeSelection(args: Args<'place'>, job: Job) {
  return stage(job, async (source) => {
    const s = get();
    const clip = region(source.audioBuffer, s.selections, s.selectionInverted);
    check(clip, 'Select material to copy or move.');
    const bins = Math.round(args.shiftHz / clip.step);
    const p = place({ clip, mode: args.mode, bins: 0, offset: 0 }, args.offsetSeconds * source.sampleRate, bins);
    check(p.bins === bins, 'Frequency shift exceeds the available spectrum.');
    check(p.offset || p.bins, 'Choose a different destination.');
    const { before, after } = extent(p);
    check((before + after) * source.channels <= 2 ** 26, 'Requested extension is too large.');
    return {
      ...(await placementRevision(source, p, args.drop, job)),
      report: { offsetSeconds: p.offset / source.sampleRate, shiftHz: p.bins * clip.step },
    };
  });
}
