import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { Check, GripVertical, RotateCcw, SlidersHorizontal } from 'lucide-react';
import { MeterId, meters } from '../../lib/metering/catalog';
import type { MeterEngine } from '../../lib/metering/engine';
import { arrange, geometry, Layout, reorder, resize, Size } from '../../lib/metering/layout';
import { MeterCanvas } from './MeterCanvas';
import type { Waterfall } from './charts';
import { defaults, type Settings } from '../../lib/metering/settings';
import { MeterOptions } from './MeterOptions';

interface Props {
  layout: Layout;
  change: (layout: Layout) => void;
  engine: MeterEngine;
  waterfall?: Waterfall;
  rate: number;
  mono: boolean;
  settings: Settings;
  apply: (id: MeterId, next: Settings) => void;
  openSettings: () => void;
}

type Action = 'move' | 'resize';
type Gesture = {
  id: number;
  move: (x: number, y: number) => void;
  finish: (commit: boolean) => void;
};

function MeterButtons({ id, reset, configure, custom }: {
  id: MeterId;
  reset: () => void;
  configure: () => void;
  custom: boolean;
}) {
  const [cleared, setCleared] = useState(false);
  useEffect(() => {
    if (!cleared) return;
    const timer = window.setTimeout(() => setCleared(false), 850);
    return () => window.clearTimeout(timer);
  }, [cleared]);
  const name = meters[id].name;
  return (
    <div className="tile-actions">
      <button aria-label={'Reset ' + name} title={'Clear ' + name + ' readings'}
        onClick={() => { reset(); setCleared(true); }}>
        {cleared ? <Check size={16} className="customized" /> : <RotateCcw size={15} />}
      </button>
      <button aria-label={'Configure ' + name} title={name + ' settings'} aria-haspopup="dialog"
        className={custom ? 'customized' : undefined} onClick={event => {
          event.currentTarget.focus({ preventScroll: true });
          configure();
        }}>
        <SlidersHorizontal size={16} />
      </button>
    </div>
  );
}

export function MeterGrid({ layout, change, engine, waterfall, rate, mono, settings, apply, openSettings }: Props) {
  const scroll = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const gesture = useRef<Gesture>(null);
  const [grid, setGrid] = useState(() => geometry(window.innerWidth, window.innerHeight));
  const [announcement, announce] = useState('');
  const [selected, setSelected] = useState<MeterId | null>(null);
  const sizes = arrange(layout, grid);
  const enabled = [...sizes.keys()];

  function end(commit: boolean) {
    gesture.current?.finish(commit);
    gesture.current = null;
  }

  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.target.getBoundingClientRect();
      end(false);
      setGrid(geometry(width, height));
    });
    observer.observe(scroll.current, { box: 'border-box' });
    const cancel = (e: globalThis.KeyboardEvent) => { if (e.key === 'Escape') end(false); };
    window.addEventListener('keydown', cancel);
    return () => {
      end(false);
      observer.disconnect();
      window.removeEventListener('keydown', cancel);
    };
  }, []);

  function move(id: MeterId, target: MeterId) {
    if (!target || id === target) return;
    change({ ...layout, order: reorder(layout.order, id, target) });
    announce(`${meters[id].name} moved to position ${enabled.indexOf(target) + 1} of ${enabled.length}`);
  }

  function sizedLayout(id: MeterId, next: Size) {
    return { ...layout, sizes: { ...layout.sizes, [grid.mode]: { ...layout.sizes[grid.mode], [id]: next } } };
  }

  function size(id: MeterId, next: Size) {
    change(sizedLayout(id, next));
    announce(`${meters[id].name} resized to ${next.w} columns and ${Math.round(next.h * grid.step)} pixels high`);
  }

  function key(e: KeyboardEvent, id: MeterId, action: Action) {
    const arrow = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].indexOf(e.key);
    if (arrow < 0) return;
    e.preventDefault();
    const step = arrow % 2 ? 1 : -1;
    if (action === 'move') move(id, enabled[enabled.indexOf(id) + step]);
    else {
      const prev = sizes.get(id);
      size(id, resize({ w: prev.w + (arrow < 2 ? step : 0), h: prev.h + (arrow >= 2 ? step * 3 : 0) }, grid.columns));
    }
  }

  function begin(e: PointerEvent<HTMLButtonElement>, id: MeterId, action: Action) {
    if (gesture.current || e.button !== 0 || !e.isPrimary) return;
    const host = scroll.current;
    const slot = e.currentTarget.closest<HTMLElement>('[data-meter]')!;
    const tile = slot.firstElementChild as HTMLElement;
    const bounds = tile.getBoundingClientRect();
    const origin = { x: e.clientX, y: e.clientY, scroll: host.scrollTop };
    const initial = sizes.get(id);
    const dx = gridRef.current.clientWidth / grid.columns;
    let x = origin.x, y = origin.y;
    let target: HTMLElement | null = null;
    let next = initial;
    let animation = 0;
    let moved = false;
    e.currentTarget.setPointerCapture(e.pointerId);

    const preview = (plan: Map<MeterId, Size>) => {
      gridRef.current?.querySelectorAll<HTMLElement>('[data-meter]').forEach(el => {
        const { w, h } = plan.get(el.dataset.meter as MeterId);
        el.style.gridColumnEnd = 'span ' + w;
        el.style.height = h * grid.step + 'px';
      });
    };
    const update = () => {
      animation = 0;
      if (!moved) return;
      const box = host.getBoundingClientRect();
      const speed = Math.min(18, Math.max(-18, y < box.top + 38 ? (y - box.top - 38) / 3 :
        y > box.bottom - 38 ? (y - box.bottom + 38) / 3 : 0));
      if (speed) {
        const before = host.scrollTop;
        host.scrollTop += speed;
        if (host.scrollTop !== before) animation = requestAnimationFrame(update);
      }
      if (action === 'move') {
        tile.style.transform = `translate3d(${x - origin.x}px, ${y - origin.y}px, 0)`;
        const over = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-meter]');
        if (over !== target) {
          target?.removeAttribute('data-drop');
          target = over && over !== slot && host.contains(over) ? over : null;
          target?.setAttribute('data-drop', '');
        }
      } else {
        const targetSize = resize({ w: initial.w + (x - origin.x) / dx,
          h: initial.h + (y - origin.y + host.scrollTop - origin.scroll) / grid.step }, grid.columns);
        if (next.w !== targetSize.w || next.h !== targetSize.h) {
          next = targetSize;
          preview(arrange(sizedLayout(id, next), grid));
        }
      }
    };

    gesture.current = {
      id: e.pointerId,
      move(px, py) {
        x = px;
        y = py;
        if (!moved) {
          if (Math.hypot(x - origin.x, y - origin.y) < 4) return;
          moved = true;
          if (action === 'move') {
            Object.assign(tile.style, { left: bounds.left + 'px', top: bounds.top + 'px',
              width: bounds.width + 'px', height: bounds.height + 'px' });
          }
          slot.dataset.action = action;
        }
        if (!animation) animation = requestAnimationFrame(update);
      },
      finish(commit) {
        if (animation) cancelAnimationFrame(animation);
        if (moved && commit) {
          update();
          if (animation) cancelAnimationFrame(animation);
          if (action === 'move') move(id, target?.dataset.meter as MeterId);
          else if (next.w !== initial.w || next.h !== initial.h) size(id, next);
          else preview(sizes);
        } else if (action === 'resize') preview(sizes);
        target?.removeAttribute('data-drop');
        delete slot.dataset.action;
        tile.removeAttribute('style');
      },
    };
  }

  const events = (id: MeterId, action: Action) => ({
    onPointerDown: (e: PointerEvent<HTMLButtonElement>) => begin(e, id, action),
    onPointerMove: (e: PointerEvent) => {
      if (gesture.current?.id === e.pointerId) gesture.current.move(e.clientX, e.clientY);
    },
    onPointerUp: (e: PointerEvent) => {
      if (gesture.current?.id !== e.pointerId) return;
      gesture.current.move(e.clientX, e.clientY);
      end(true);
    },
    onPointerCancel: (e: PointerEvent) => { if (gesture.current?.id === e.pointerId) end(false); },
    onLostPointerCapture: (e: PointerEvent) => { if (gesture.current?.id === e.pointerId) end(false); },
    onKeyDown: (e: KeyboardEvent) => key(e, id, action),
  });

  return (
    <div className="meter-scroll" ref={scroll}>
      <span role="status" className="sr-only">{announcement}</span>
      {!enabled.length && (
        <div className="empty-meters">
          <h2>All meters are hidden</h2>
          <button className="utility-button primary" onClick={openSettings}>Add meters</button>
        </div>
      )}
      <div className="meter-grid" ref={gridRef}
        style={{ gridTemplateColumns: `repeat(${grid.columns}, minmax(0, 1fr))` }}>
        {enabled.map(id => {
          const { w, h } = sizes.get(id);
          const meter = meters[id];
          const options = settings[id];
          const average = 'cumulative' in options && options.cumulative === 'on';
          return (
            <section key={id} data-meter={id} aria-label={meter.name}
              style={{ gridColumnEnd: 'span ' + w, height: h * grid.step }}>
              <div className="meter-tile">
                <div className="tile-heading">
                  <button className="meter-grip" aria-label={'Move ' + meter.name}
                    title={meter.description + '. Drag or use arrow keys to move.'} {...events(id, 'move')}>
                    <GripVertical size={17} /><span>{meter.name}</span>
                  </button>
                  {average && <span className="meter-average" title="Cumulative since reset"
                    data-point={['levels', 'vu', 'balance'].includes(id) || (id === 'correlation' && settings.correlation.mode === 'wide')}>
                    Avg
                  </span>}
                  <MeterButtons id={id}
                    custom={Object.keys(settings[id]).some(key => settings[id][key] !== defaults[id][key])}
                    reset={() => { engine.resetMeter(id); announce(meter.name + ' readings cleared'); }}
                    configure={() => setSelected(id)} />
                </div>
                <MeterCanvas id={id} engine={engine} rate={rate} mono={mono} settings={settings}
                  waterfall={id === 'waterfall' ? waterfall : undefined} />
                <button className="meter-resize" aria-label={'Resize ' + meter.name}
                  title="Drag or use arrow keys to resize" {...events(id, 'resize')}>
                  <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
                    <path d="M3 15 15 3M9 15l6-6" stroke="currentColor" strokeWidth="1.3" />
                  </svg>
                </button>
              </div>
            </section>
          );
        })}
      </div>
      {selected && <MeterOptions id={selected} engine={engine} settings={settings} mono={mono} rate={rate}
        apply={apply} close={() => setSelected(null)} />}
    </div>
  );
}
