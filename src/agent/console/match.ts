import { findClipMatches, matchedProject, matchInputs, matchPlan } from '../../lib/console/clipMatch';
import { exactSearch } from '../../lib/processors/alignment';
import { check, type Job } from '../jobs';
import { findClip, type Context } from './context';
import type { Op } from './schema';

// Use the same trimmed, already warped clip audio and the same reference
// origin as the Match clips dialog. Never move an unrelated take or write
// Editor gain compensation while working on the Console arrangement.
export async function match(c: Context, a: Op<'match'>, job: Job) {
  const time = a.mode === 'time';
  check(time || (!a.search && !a.choices), 'Search and choices apply only to time matching.');
  check(!a.choices || a.choices.length === a.clips.length, 'Specify one choice per candidate clip.');
  const clips = [a.reference, ...a.clips].map((id) => findClip(c, id));
  check(new Set(clips).size === clips.length, 'Choose distinct reference and candidate clips.');
  const inputs = matchInputs({ ...c.project, clips }, c.library);
  check(inputs.length === clips.length, 'All matched clips must have available audio.');
  const byClip = new Map(inputs.map((v) => [v.clip, v.id]));
  const ref = byClip.get(clips[0]);
  const analysis = await findClipMatches(
    inputs,
    c.library,
    ref,
    time ? { ...exactSearch, ...a.search } : undefined,
    job.signal,
    (p) => job.update(p, time ? 'Aligning clips' : 'Measuring clip loudness'),
  );
  job.signal.throwIfAborted();
  const selection: Record<number, number> = {};
  for (const [i, choice] of (a.choices ?? []).entries()) {
    const id = byClip.get(clips[i + 1]);
    check(!choice || !!analysis.choices[id]?.[choice], 'Missing alignment choice for candidate ' + (i + 1) + '.');
    selection[id] = choice;
  }
  const plan = matchPlan(analysis, selection, c.library);
  check(
    plan.changes.size,
    time
      ? 'No reliable time match found. Adjust search settings or use a different reference.'
      : 'No other clip had measurable loudness.',
  );
  const results = clips.map((clip) => {
    const id = byClip.get(clip);
    const change = plan.changes.get(clip.id);
    const offset = plan.offsets[id];
    return {
      clip: clip.id,
      reference: id === ref,
      matched: id === ref || !!change,
      start: change?.start ?? clip.start,
      gainDb: change?.gain ?? clip.gain,
      measuredLufs: analysis.loudness?.[id],
      ...(time && {
        offsetSeconds: offset?.seconds,
        score: offset?.score,
        pins: offset?.map ? Math.max(0, offset.map.length - 2) : 0,
        choices: analysis.choices[id]?.map(({ seconds, score, overlap }) => ({ seconds, score, overlap })),
      }),
    };
  });
  c.project = matchedProject(c.project, plan.changes);
  const count = results.filter((clip) => !clip.reference && clip.matched).length;
  return {
    summary:
      (time ? 'Align ' : 'Match loudness of ') +
      count +
      ' of ' +
      a.clips.length +
      ' clips to ' +
      inputs.find((v) => v.id === ref).label +
      (plan.limited ? ' · Gain limited' : ''),
    clips: results,
    limited: plan.limited,
    varispeed: plan.varispeed,
    first: plan.first,
  };
}
