import { Disc3 } from 'lucide-react';
import { useAppStore } from '../../store';
import { isEmptySession, useConsole } from '../../lib/console/session';
import { useTransport } from '../../lib/console/transport';
import { sessionReady, openDemo } from '../../lib/console/actions';
import { Dialog } from './Controls';
import { demo, type DemoProgress } from '../../lib/console/demo';
import { timecode } from '../../lib/console/model';

const size = (demo.bytes / 1e6).toFixed(1) + ' MB';
const details = demo.tracks + ' tracks · ' + timecode(demo.duration) + ' · ' + size;

// A miniature of the Meniscus score. No artwork or session requests on startup.
function Cover() {
  return (
    <svg className="demo-cover" aria-hidden="true" viewBox="0 0 88 72" fill="none" stroke="currentColor">
      {Array.from({ length: 8 }, (_, i) => (
        <ellipse key={i} cx="44" cy="54" rx={42 - 4.7 * i} ry={2 + 1.6 * i} strokeWidth=".9" />
      ))}
      <g strokeWidth="1.1">
        <path d="M44 4C40 18 28 27 28 36a16 16 0 0 0 32 0C60 27 48 18 44 4Z" />
        {[0, 1, 2, 3, 4, 5].map((k) => (
          <path key={k} d={`M44 4 C${45 - k * 2} 19 ${23 + k * 5} 29 ${39 + k * 2} 40 Q${54 + k * 3} 53 44 52`} />
        ))}
      </g>
      <circle cx="44" cy="53" r="3.7" fill="#ec4c21" stroke="none" />
    </svg>
  );
}

export function OpenDemo() {
  const empty = useConsole(isEmptySession);
  const ready = useTransport(sessionReady);
  const idle = useAppStore((s) => !s.recordings.length && !s.isProcessing);
  if (!empty || !ready || !idle) return null;
  return (
    <button type="button" title={demo.title + ' · ' + details} onClick={() => void openDemo()}>
      <Disc3 />
      Open demo
      <small className="demo-size" aria-hidden="true">
        {size}
      </small>
    </button>
  );
}

export function OpeningDemo({
  detail,
  percent,
  cancel,
}: {
  detail: DemoProgress;
  percent: number;
  cancel: () => void;
}) {
  const { archive, bytes, stage } = detail;
  const activity = {
    connecting: 'Connecting to the demo',
    header: 'Reading session data',
    sources: 'Preparing audio',
    samples: 'Loading sampler instruments',
    arrangement: 'Setting up the mixer',
  }[stage];
  return (
    <Dialog
      className="demo-progress"
      title="Opening demo"
      icon={<Disc3 />}
      close={cancel}
      footer={
        <button className="utility-button" onClick={cancel}>
          Cancel
        </button>
      }
    >
      <div className="demo-title">
        <Cover />
        <div>
          <strong>{demo.title}</strong>
          <p>{details}</p>
        </div>
      </div>
      <div className="demo-activity">
        <div role="status">
          <strong>{activity}</strong>
          <p>{stage === 'arrangement' ? archive.clips + ' clips' : archive?.name.replace(/\.wav$/i, '')}</p>
        </div>
        <b>{percent}%</b>
      </div>
      <progress value={percent} max={100} aria-label="Opening demo" />
      <dl>
        <dt>Download</dt>
        <dd>
          {(bytes / 1e6).toFixed(1)} / {size}
        </dd>
        <dt>Audio files ready</dt>
        <dd>{archive ? archive.sourcesReady + ' / ' + archive.sources : '—'}</dd>
        <dt>Instrument samples ready</dt>
        <dd>{archive ? archive.samplesReady + ' / ' + archive.samples : '—'}</dd>
      </dl>
    </Dialog>
  );
}
