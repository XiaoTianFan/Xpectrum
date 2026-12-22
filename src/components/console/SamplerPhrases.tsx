import { tapAfterDrag } from './Controls';
import { useMemo, useState } from 'react';
import { Dices, Piano, Rows3 } from 'lucide-react';
import { slicePattern, phraseDefault, phraseOrders, originalPhrase } from '../../lib/console/slicePhrase';
import { grids } from '../../lib/console/midiDevices';
import { maxTime, type Track } from '../../lib/console/model';
import { noteLimit } from '../../lib/console/instrument';
import { session, change } from '../../lib/console/session';
import { transport } from '../../lib/console/transport';
import { padIndex } from '../../lib/console/sampler';
import { newSeed, updateDevices } from './midiDeviceEdit';
import { Choice, Numeric } from './PatternFields';

export function SamplerPhrases({ track }: { track: Track }) {
  const { sample: s, sampler: p } = track.instrument;
  const [setup, edit] = useState({
    ...phraseDefault,
    count: p.slices.length,
    fill: Math.min(p.slices.length, 9),
    start: Math.round(transport().seconds * 1000) / 1000,
  });
  const [notice, show] = useState('');
  const pattern = useMemo(() => slicePattern(p, setup), [p, setup]);
  const changeSettings = (a: Partial<typeof setup>) => {
    show('');
    edit({ ...setup, ...a });
  };
  const roll = () => {
    const t = session().project.tracks.find((t) => t.id === track.id);
    const notes = t.instrument.notes.concat(originalPhrase(p, s, setup.start));
    if (notes.some((n) => n.start + n.duration > maxTime) || notes.length > noteLimit) {
      show('This phrase exceeds the piano roll limit.');
      return;
    }
    notes.sort((a, b) => a.start - b.start);
    change(
      t.id,
      {
        instrument: { ...t.instrument, notes },
        ...(t.midiDevices && { midiDevices: { ...t.midiDevices, recorded: true } }),
      },
      'Place original slice timing',
    );
    show('Added ' + p.slices.length + ' notes to the piano roll at ' + setup.start.toFixed(2) + ' s.');
  };
  const write = () => {
    if (pattern.start >= maxTime) return;
    updateDevices(track, { sequence: pattern }, 'Write slice pattern');
    show('Step sequencer updated. Press Play to listen.');
  };
  const random = ['scatter', 'shuffle', 'pulse'].includes(setup.order);
  return (
    <div className="slice-compose">
      <div className="sample-fields">
        <Choice
          label="Order"
          value={setup.order}
          options={phraseOrders}
          update={(order) => changeSettings({ order })}
        />
        <Numeric
          label="Steps"
          value={setup.count}
          min={1}
          max={64}
          update={(count) => changeSettings({ count, fill: Math.min(count, setup.fill) })}
        />
        {setup.order === 'pulse' && (
          <Numeric
            label="Hits"
            value={setup.fill}
            min={1}
            max={setup.count}
            update={(fill) => changeSettings({ fill })}
          />
        )}
        <label>
          Grid
          <select value={setup.division} onChange={(e) => changeSettings({ division: +e.target.value })}>
            {Object.entries(grids).map(([value, name]) => (
              <option key={value} value={value}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <Numeric
          label="Repeats"
          min={1}
          max={32}
          value={setup.repeats}
          update={(repeats) => changeSettings({ repeats })}
        />
        <Numeric label="Swing %" min={0} max={75} value={setup.swing} update={(swing) => changeSettings({ swing })} />
        <Numeric
          label="Start (s)"
          min={0}
          max={maxTime - 0.01}
          step={0.001}
          value={setup.start}
          update={(start) => changeSettings({ start })}
        />
        {random && (
          <Numeric
            label="Seed"
            min={0}
            max={4294967295}
            value={setup.seed}
            update={(seed) => changeSettings({ seed })}
          />
        )}
      </div>
      <div className="pad-sequence" aria-label="Slice order">
        {pattern.steps.map(([step], i) => (
          <span key={i} data-on={!!step}>
            {step ? padIndex(p, step.pitch) + 1 : '·'}
          </span>
        ))}
      </div>
      <div className="sample-actions">
        {random && (
          <button
            onTouchStart={tapAfterDrag}
            className="utility-button"
            onClick={() => changeSettings({ seed: newSeed() })}
          >
            <Dices size={15} />
            New seed
          </button>
        )}
        <button onTouchStart={tapAfterDrag} className="utility-button primary" onClick={write}>
          <Rows3 size={15} />
          {track.midiDevices?.sequence ? 'Replace step pattern' : 'Send to step sequencer'}
        </button>
        <button onTouchStart={tapAfterDrag} className="utility-button" onClick={roll}>
          <Piano size={15} />
          Place original timing in piano roll
        </button>
        <span className="studio-note" role="status">
          {notice || 'Original timing places one unquantized pass starting at the chosen time.'}
        </span>
      </div>
    </div>
  );
}
