import { useState } from 'react';
import {
  ArrowRight,
  AudioLines,
  Clapperboard,
  Drum,
  Guitar,
  LayoutTemplate,
  Mic2,
  Piano,
  Podcast,
  RadioTower,
  SlidersVertical,
  Waves,
} from 'lucide-react';
import { createFromTemplate, sessionReady } from '../../lib/console/actions';
import { useTransport } from '../../lib/console/transport';
import { session } from '../../lib/console/session';
import { channelLabel, templates, type SessionTemplate } from '../../lib/console/templates';
import { Dialog } from './Controls';
import { adjust } from './desk';
import './templates.css';

const symbols = { vocals: Mic2, podcast: Podcast, band: Guitar, beats: Drum, score: Clapperboard, design: Waves };
const channels = { audio: AudioLines, instrument: Piano, bus: SlidersVertical, aux: RadioTower };

function routingSummary(recipe: SessionTemplate) {
  const parts = [];
  for (const kind of ['audio', 'instrument'] as const) {
    const n = recipe.tracks.filter((t) => t.kind === kind).length;
    if (n) parts.push(n + (kind === 'audio' ? ' audio' : ' instruments'));
  }
  return parts.length === 1 ? parts[0] + ' tracks' : parts.join(' · ');
}

function Routing({ recipe, bpm }: { recipe: SessionTemplate; bpm: number }) {
  return (
    <ul className="template-routing" aria-label="Mixer routing">
      {recipe.tracks.map((t) => {
        const Icon = channels[t.kind];
        return (
          <li key={t.name}>
            <Icon size={15} color={t.color} />
            <strong>{t.name}</strong>
            <span>{channelLabel(t, bpm)}</span>
            <ArrowRight size={13} aria-label="to" />
            <span>{t.output ?? 'Master'}</span>
          </li>
        );
      })}
    </ul>
  );
}

export default function TemplateChooser({ close }: { close: () => void }) {
  const [recipe, choose] = useState(templates[0]);
  const [name, rename] = useState<string>();
  const [tempo, setTempo] = useState<string>();
  const [include, setInclude] = useState(true);
  const ready = useTransport(sessionReady);
  const title = name ?? recipe.name;
  const bpm = recipe.snap && tempo !== undefined ? Number(tempo) : recipe.bpm;
  const valid = bpm >= 20 && bpm <= 400 && Number.isInteger(bpm);
  const create = async () => {
    if (!valid || !(await createFromTemplate(recipe, title, bpm, include))) return;
    adjust({
      pane: 'both',
      bottom: 'mixer',
      grid: recipe.snap ? 'bars' : 'time',
      keys: true,
      showOutputs: true,
      zoom: 1,
      offset: 0,
      multiple: false,
      regionTool: false,
      reveal: session().track,
      inspector: undefined,
      detail: undefined,
      selectedMarker: undefined,
    });
  };
  return (
    <Dialog
      className="template-dialog"
      title="New from template"
      icon={<LayoutTemplate />}
      close={close}
      footer={
        <>
          <button className="utility-button" onClick={close}>
            Cancel
          </button>
          <button className="utility-button primary" disabled={!ready || !title.trim() || !valid} onClick={create}>
            Create session
          </button>
        </>
      }
    >
      <div className="template-grid">
        <div className="template-list" role="group" aria-label="Session templates">
          {templates.map((item) => {
            const Icon = symbols[item.id];
            return (
              <button type="button" key={item.id} aria-pressed={recipe === item} onClick={() => choose(item)}>
                <Icon size={21} />
                <span>
                  {item.name}
                  <small aria-hidden="true">{routingSummary(item)}</small>
                </span>
              </button>
            );
          })}
        </div>
        <div className="template-detail">
          <div aria-live="polite">
            <h3>{recipe.name}</h3>
            <p>{recipe.description}</p>
          </div>
          <div className="template-fields">
            <label>
              Session name
              <input type="text" value={title} maxLength={120} onChange={(e) => rename(e.target.value)} />
            </label>
            {!!recipe.snap && (
              <label>
                Tempo (BPM)
                <input
                  type="number"
                  inputMode="numeric"
                  value={tempo ?? recipe.bpm}
                  min={20}
                  max={400}
                  aria-invalid={!valid}
                  onChange={(e) => setTempo(e.target.value)}
                />
              </label>
            )}
          </div>
          {!valid && <p role="alert">Choose a whole number from 20 to 400 BPM.</p>}
          {recipe.bars ? (
            <label className="template-start">
              <input type="checkbox" checked={include} onChange={(e) => setInclude(e.target.checked)} />
              Include editable {recipe.bars}-bar loop
            </label>
          ) : (
            <p className="template-start">Open a file on a track or arm a track to record.</p>
          )}
          <Routing recipe={recipe} bpm={valid ? bpm : recipe.bpm} />
          {!ready && <p role="alert">Finish recording or save any recovery audio first.</p>}
        </div>
      </div>
    </Dialog>
  );
}
