import { useEffect } from 'react';
import { stageConsole, useTransport } from '../../lib/console/transport';
import { useConsole } from '../../lib/console/session';
import { clamp } from '../../lib/console/model';
import { adjust, shortcuts, useDesk } from './desk';
import { drag, useSize } from './Controls';
import { Inspector } from './Inspector';
import { Mixer, MixerHeader } from './Mixer';
import { Timeline } from './Timeline';
import { Toolbar } from './Toolbar';
import './console.css';

function Loading() {
  const percent = useTransport((s) => (s.phase === 'preparing' ? Math.round(s.progress * 100) : null));
  return percent === null ? null : (
    <div className="preparing-mix" role="status">
      Preparing mix · {percent}%
    </div>
  );
}

export default function Console() {
  const library = useConsole((s) => s.library);
  useEffect(stageConsole, [library]);
  const pane = useDesk((s) => s.pane),
    ratio = useDesk((s) => s.ratio);
  const [ref, { height }] = useSize<HTMLDivElement>();
  const small = height > 0 && height < 432;
  const layout = small && pane === 'both' ? 'timeline' : pane;
  const split = clamp(Math.max(ratio === 0.4 ? 266 : 0, Math.round(height * ratio)), 112, Math.max(112, height - 318));
  useEffect(() => {
    window.addEventListener('keydown', shortcuts);
    return () => window.removeEventListener('keydown', shortcuts);
  }, []);
  return (
    <main className="console-desk" aria-label="Console">
      <Toolbar />
      <div
        ref={ref}
        className={'desk-panels ' + layout}
        style={{
          gridTemplateRows:
            layout === 'both'
              ? split + 'px 10px 40px minmax(0,1fr)'
              : layout === 'timeline'
                ? 'minmax(0,1fr) 40px'
                : '40px minmax(0,1fr)',
        }}
      >
        {layout !== 'mixer' && <Timeline />}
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
        <MixerHeader short={small} />
        {layout !== 'timeline' && <Mixer />}
      </div>
      <Loading />
      <Inspector />
    </main>
  );
}
