import { ArrowUpRight, Disc3 } from 'lucide-react';
import { useAppStore } from '../../store';
import { isEmptySession, useConsole } from '../../lib/console/session';
import { useTransport } from '../../lib/console/transport';
import { demoTransportReady, openDemo } from '../../lib/console/actions';
import { demo } from '../../lib/console/demo';
import { timecode } from '../../lib/console/model';

const details = demo.tracks + ' tracks · ' + timecode(demo.duration) + ' · ' + (demo.bytes / 1e6).toFixed(1) + ' MB';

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

export function OpenDemo({ placement }: { placement: 'editor' | 'console' | 'menu' }) {
  const empty = useConsole(isEmptySession);
  const ready = useTransport(demoTransportReady);
  const idle = useAppStore((s) => !s.recordings.length && !s.isProcessing);
  if (!empty || !ready || !idle) return null;
  if (placement !== 'editor') {
    return (
      <button
        type="button"
        className={placement === 'console' ? 'desk-button' : undefined}
        title={demo.title + ' · ' + details}
        onClick={openDemo}
      >
        <Disc3 size={17} />
        Open demo
      </button>
    );
  }
  return (
    <button type="button" className="open-demo" onClick={openDemo}>
      <Cover />
      <span>
        <span className="demo-action">
          Open demo <ArrowUpRight size={15} />
        </span>
        <strong>{demo.title}</strong>
        <span className="demo-details">{details}</span>
      </span>
    </button>
  );
}
