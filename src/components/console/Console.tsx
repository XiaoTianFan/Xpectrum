import { useEffect, useLayoutEffect, useState } from 'react';
import { Maximize2, Minimize2, Piano, SlidersVertical, ChevronDown, ChevronUp } from 'lucide-react';
import { stageConsole, useTransport } from '../../lib/console/transport';
import { useConsole } from '../../lib/console/session';
import { clamp } from '../../lib/console/model';
import { adjust, shortcuts, useDesk } from './desk';
import { drag, useSize } from './Controls';
import { Inspector } from './Inspector';
import { Mixer, MixerHeader } from './Mixer';
import { Timeline } from './Timeline';
import type { LaneSize } from './TimelineTools';
import { Action, Toolbar } from './Toolbar';
import { PianoRoll } from './PianoRoll';
import './console.css';
import './studio.css';

function Loading() {
  const percent = useTransport((s) => (s.phase === 'preparing' ? Math.round(s.progress * 100) : null));
  return percent === null ? null : (
    <div className="preparing-mix" role="status">
      Preparing mix · {percent}%
    </div>
  );
}

export default function Console() {
  const [size, setSize] = useState<LaneSize>({ height: 56, minimum: 56 });
  const library = useConsole((s) => s.library);
  useEffect(stageConsole, [library]);
  const pane = useDesk((s) => s.pane),
    ratio = useDesk((s) => s.ratio);
  const [ref, { height }] = useSize<HTMLDivElement>();
  const track = useConsole((s) => s.project.tracks.find((t) => t.id === s.track));
  const bottom = useDesk((s) => s.bottom);
  const reveal = useDesk((s) => s.reveal);
  const piano = !!track?.instrument && bottom === 'piano';
  const small = height > 0 && height < 345;
  const layout = small && pane === 'both' ? 'timeline' : pane;
  // A phone in landscape already swaps the two panels. Explicit expansion
  // frees the mixer switcher row, with the ruler button still available.
  const focusTimeline = small && pane === 'timeline';
  const split = clamp(Math.max(ratio === 0.4 ? 260 : 0, Math.round(height * ratio)), 150, Math.max(150, height - 192));
  useLayoutEffect(() => {
    if (!reveal) return;
    const rows = ref.current?.querySelectorAll<HTMLElement>('[data-strip-id],[data-track-id]');
    rows?.forEach((el) => {
      if (el.dataset.stripId === reveal || el.dataset.trackId === reveal)
        el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    });
    adjust({ reveal: undefined });
  }, [reveal, ref]);
  useEffect(() => {
    window.addEventListener('keydown', shortcuts);
    return () => window.removeEventListener('keydown', shortcuts);
  }, []);
  return (
    <main className="console-desk" aria-label="Console">
      <Toolbar size={layout === 'mixer' ? undefined : size} />
      <div
        ref={ref}
        className={'desk-panels ' + layout + (focusTimeline ? ' expanded' : '')}
        style={{
          gridTemplateRows:
            layout === 'both'
              ? split + 'px 10px 40px minmax(0,1fr)'
              : layout === 'timeline'
                ? focusTimeline
                  ? 'minmax(0,1fr)'
                  : 'minmax(0,1fr) 40px'
                : '40px minmax(0,1fr)',
        }}
      >
        {layout !== 'mixer' && <Timeline reportSize={setSize} />}
        {layout === 'both' && (
          <div
            className="panel-divider"
            role="separator"
            aria-orientation="horizontal"
            tabIndex={0}
            aria-label="Resize timeline and mixer"
            aria-valuenow={Math.round(ratio * 100)}
            onDoubleClick={() => adjust({ ratio: 0.4 })}
            onKeyDown={(e) => {
              if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return;
              e.preventDefault();
              adjust({ ratio: clamp(ratio + (e.key === 'ArrowUp' ? -0.04 : 0.04), 0.12, 0.78) });
            }}
            onPointerDown={(e) => {
              const top = ref.current.getBoundingClientRect().top;
              drag(e, (event) => adjust({ ratio: clamp((event.clientY - top) / height, 0.12, 0.78) }));
            }}
          />
        )}
        {piano ? (
          <div className="mixer-header piano-header">
            <button
              className="mixer-heading"
              onClick={() => adjust({ bottom: 'mixer', pane: small || layout === 'mixer' ? 'mixer' : 'both' })}
              title="Back to mixer"
            >
              <SlidersVertical size={16} />
              Mixer
            </button>
            <button
              className="desk-button"
              aria-expanded={layout !== 'timeline'}
              data-on={layout !== 'timeline'}
              onClick={() =>
                adjust({ pane: layout === 'timeline' ? (small ? 'mixer' : 'both') : small ? 'both' : 'timeline' })
              }
              title={layout === 'timeline' ? 'Show piano roll' : 'Hide piano roll'}
            >
              {layout === 'timeline' ? <ChevronUp size={16} /> : <ChevronDown size={16} />}Piano roll
            </button>
            <span style={{ color: track.color }}>{track.name}</span>
            <Action
              small
              icon={layout === 'mixer' ? Minimize2 : Maximize2}
              label={layout === 'mixer' ? 'Show timeline' : 'Expand piano roll'}
              run={() => adjust({ pane: layout === 'mixer' ? 'both' : 'mixer' })}
            />
          </div>
        ) : (
          <MixerHeader
            short={small}
            extra={
              track?.instrument && (
                <button
                  className="desk-button"
                  onClick={() => adjust({ bottom: 'piano', pane: small || pane === 'mixer' ? 'mixer' : 'both' })}
                >
                  <Piano size={16} />
                  Piano roll
                </button>
              )
            }
          />
        )}
        {layout !== 'timeline' && (piano ? <PianoRoll track={track} /> : <Mixer />)}
      </div>
      <Loading />
      <Inspector />
    </main>
  );
}
