// Develop the short score in place. Each study owns its passage and mixer moves.
import { studies, studyId, scoreId } from '../../src/lib/console/demoScore.ts';
import { p } from './score.ts';
import { variation } from './form.ts';
import './studies/fill.ts';
import './studies/together.ts';
import './studies/table.ts';
import './studies/drawing.ts';
import './studies/pane.ts';
import './studies/flight.ts';
import './studies/fracture.ts';
import './studies/reunion.ts';

// Attach listening cues after composition. IDs survive edits and do not
// rely on the serial order of notes written in the individual studies.
for (const [i, cue] of studies.entries()) {
  const t = p.tracks.find((t) => t.id === scoreId(cue.source));
  const { time } = variation(i + 1);
  const events = t.instrument?.notes ?? p.clips.filter((c) => c.track === t.id);
  const hit = events.filter((e) => e.start >= time - 1 && e.start < time + 9).sort((a, b) => a.start - b.start)[0];
  if (!hit) throw Error('Missing entrance for ' + cue.title);
  hit.id = studyId(i);
  if (cue.view === 'stretch') {
    const cut = p.clips.find((c) => c.track === t.id && c.warp && c.start >= time && c.start < time + 7);
    if (!cut) throw Error('Missing slow motion cut');
    cut.id = scoreId(cue.clip);
  }
}
