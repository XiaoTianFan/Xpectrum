import { useRide } from './liveControls';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ScanLine } from 'lucide-react';
import type { Track } from '../../lib/console/model';
import { noteName } from '../../lib/console/instrument';
import { keyGroups, layering, type Slice } from '../../lib/console/sampler';
import { sampleJob } from '../../lib/console/sampleJobs';
import { tapAfterDrag } from './Controls';
import { padControl } from '../../lib/console/samplerLanes';
import { useLaneReading } from './laneReadout';
import { Choice, Numeric } from './PatternFields';
import { editSample } from './samplerEdit';

export function SamplerZones({
  track,
  index,
  pick,
  change,
}: {
  track: Track;
  index: number;
  pick: (i: number) => void;
  change: (patch: Partial<Slice>, key?: string) => void;
}) {
  const { sampler: p, sample: s } = track.instrument;
  const { slices, end } = p;
  const writing = useRide(track.id);
  const current = slices[index];
  const lane = padControl(index, 'correction');
  const correction = useLaneReading(track.mix.curves[lane], current.correction ?? 0, false);
  const groups = useMemo(() => keyGroups(p), [slices, p.root]);
  const focus = groups.find((g) => g.cuts.includes(index));
  const position = focus.cuts.indexOf(index),
    count = focus.cuts.length;
  const cycle = p.layers === 'cycle';
  const [busy, status] = useState(false);
  const [message, report] = useState('');
  const abort = useRef<AbortController>(null);
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    status(false);
    return () => abort.current?.abort();
  }, [s, slices, end]);
  useEffect(() => {
    report('');
  }, [s]);
  useEffect(() => {
    const node = strip.current;
    const button = node?.querySelector<HTMLElement>('[aria-pressed=true]');
    if (!button) return;
    const row = node.getBoundingClientRect(),
      cell = button.getBoundingClientRect();
    if (cell.left < row.left || cell.right > row.right)
      node.scrollLeft += cell.left - row.left - (row.width - cell.width) / 2;
  }, [index, slices]);
  async function learn() {
    abort.current?.abort();
    const job = (abort.current = new AbortController());
    status(true);
    report('');
    try {
      const roots = await sampleJob(
        { kind: 'roots', planes: s.planes, rate: s.rate, edges: [...slices.map((a) => a.frame), end] },
        job.signal,
      );
      if (job.signal.aborted) return;
      const n = roots.filter(Boolean).length;
      if (n)
        editSample(
          track,
          { slices: slices.map((v, i) => (roots[i] ? { ...v, ...roots[i] } : v)) },
          undefined,
          'Learn root keys',
        );
      report(
        n === slices.length
          ? 'Tuned ' + n + ' of ' + n
          : 'Tuned ' + n + ' of ' + slices.length + ' · Unclear pitches kept their settings.',
      );
    } catch (e) {
      if (!job.signal.aborted) report(e instanceof Error ? e.message : 'Could not analyze root keys.');
    } finally {
      if (!job.signal.aborted) status(false);
    }
  }
  return (
    <>
      <div className="zone-table" ref={strip} role="group" aria-label="Key zones">
        {groups.map((g) => (
          <div key={g.root} className="zone-root">
            <span>
              {noteName(g.low)} – {noteName(g.high)}
            </span>
            <div>
              {g.cuts.map((cut, i) => (
                <button
                  type="button"
                  key={cut}
                  onTouchStart={tapAfterDrag}
                  aria-pressed={cut === index}
                  onClick={() => pick(cut)}
                  aria-label={'Play slice ' + (cut + 1) + ' · ' + noteName(g.root)}
                >
                  {noteName(g.root)}
                  {g.cuts.length > 1 && <small>{i + 1}</small>}
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
      <div className="sample-fields zones" key={index}>
        <label>
          Slice root
          <select
            value={focus.root}
            onChange={(e) => {
              change({ root: +e.target.value });
              report('');
            }}
          >
            {Array.from({ length: 128 }, (_, i) => (
              <option value={i} key={i}>
                {noteName(i)}
              </option>
            ))}
          </select>
        </label>
        <Numeric
          label="Correction (ct)"
          min={-100}
          max={100}
          step={0.1}
          value={correction}
          lane={lane}
          automated={!writing && !!track.mix.curves[lane]?.length}
          update={(correction) => {
            change({ correction }, 'correction');
            report('');
          }}
        />
        <Choice
          label="Same key"
          value={p.layers ?? 'velocity'}
          options={layering}
          update={(layers) => editSample(track, { layers })}
        />
        <button className="utility-button primary" onTouchStart={tapAfterDrag} onClick={learn} disabled={busy}>
          <ScanLine size={14} />
          {busy ? 'Listening…' : 'Learn roots'}
        </button>
      </div>
      <div className="sample-hint">
        <span>
          {noteName(focus.low)} – {noteName(focus.high)} ·{' '}
          {count === 1
            ? 'One layer'
            : cycle
              ? 'Take ' + (position + 1) + ' of ' + count
              : 'Velocity ' +
                (1 + Math.ceil((position * 127) / count)) +
                '–' +
                Math.ceil(((position + 1) * 127) / count)}
        </span>
        <span role="status">
          {message ||
            (slices.length === 1
              ? 'Split the sample to map more notes.'
              : cycle
                ? 'Repeated keys cycle through takes.'
                : 'Map softer takes first at each root.')}
        </span>
      </div>
    </>
  );
}
