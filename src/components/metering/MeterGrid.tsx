import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { Check, GripVertical, RotateCcw, SlidersHorizontal } from 'lucide-react';
import { MeterId, meters } from '../../lib/metering/catalog';
import type { MeterEngine } from '../../lib/metering/engine';
import { arrange, geometry, Layout, meterSize, reorder, resize, snapSize, Size } from '../../lib/metering/layout';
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
  move: (x: number, y: number, alt: boolean) => void;
  finish: (commit: boolean) => void;
};

// Flex bases are rounded to subpixels by browsers. Leave one rounding unit
// of slack so a complete row cannot wrap its final card by accident.
function basis(w: number, columns: number) {
  return 'calc(' + 100 * w / columns + '% - 0.02px)';
}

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
      const element = gridRef.current;
      const css = getComputedStyle(element);
      setGrid(geometry(width, height, element.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight)));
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
    announce(`${meters[id].name} resized to ${Math.round(next.w * grid.unit)} by ${Math.round(next.h * grid.step)} pixels`);
  }

  function key(e: KeyboardEvent, id: MeterId, action: Action) {
    const arrow = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].indexOf(e.key);
    if (arrow < 0) return;
    e.preventDefault();
    const step = arrow % 2 ? 1 : -1;
    if (action === 'move') move(id, enabled[enabled.indexOf(id) + step]);
    else {
      const prev = sizes.get(id);
      const pixels = step * (e.shiftKey ? 1 : 8);
      size(id, resize({ w: prev.w + (arrow < 2 ? pixels / grid.unit : 0),
        h: prev.h + (arrow >= 2 ? pixels / grid.step : 0) }, grid.columns, grid.minWidth));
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
    const start = slot.getBoundingClientRect();
    const cards = Array.from(gridRef.current.querySelectorAll<HTMLElement>('[data-meter]'), (el: HTMLElement) => ({
      el, id: el.dataset.meter as MeterId, box: el.getBoundingClientRect(),
    }));
    const targets = cards.filter(card => card.id !== id).map(card => ({
      id: card.id, ...sizes.get(card.id),
      natural: meterSize(layout, card.id, grid),
      right: (card.box.right - start.left) / grid.unit,
      bottom: (card.box.bottom - start.top) / grid.step,
    }));
    let x = origin.x, y = origin.y, free = e.altKey;
    let target: MeterId = id;
    let next = initial;
    let animation = 0;
    let moved = false;
    e.currentTarget.setPointerCapture(e.pointerId);

    const preview = (plan: Map<MeterId, Size>) => {
      const order = [...plan.keys()];
      for (const { el, id: key } of cards) {
        const { w, h } = plan.get(key);
        el.style.order = String(order.indexOf(key));
        el.style.width = basis(w, grid.columns);
        el.style.height = h * grid.step + 'px';
      }
    };
    const update = (scrollPage = true) => {
      animation = 0;
      if (!moved) return;
      const box = host.getBoundingClientRect();
      const speed = Math.min(18, Math.max(-18, y < box.top + 38 ? (y - box.top - 38) / 3 :
        y > box.bottom - 38 ? (y - box.bottom + 38) / 3 : 0));
      if (scrollPage && speed) {
        const before = host.scrollTop;
        host.scrollTop += speed;
        if (host.scrollTop !== before) animation = requestAnimationFrame(() => update());
      }
      if (action === 'move') {
        tile.style.transform = `translate3d(${x - origin.x}px, ${y - origin.y}px, 0) scale(.44)`;
        // Hit-test the original slots in scroll coordinates. Testing the
        // reflowed siblings can oscillate between two targets at rest.
        const py = y + host.scrollTop - origin.scroll;
        let nearest = id, best = Infinity;
        for (const card of cards) {
          const b = card.box;
          const distance = Math.hypot(Math.max(b.left - x, x - b.right, 0), Math.max(b.top - py, py - b.bottom, 0));
          if (distance < best) { best = distance; nearest = card.id; }
        }
        if (target !== nearest) {
          target = nearest;
          preview(arrange({ ...layout, order: reorder(layout.order, id, target) }, grid));
        }
        slot.dataset.placement = meters[id].name + ' · ' + (enabled.indexOf(target) + 1);
      } else {
        const { size: targetSize, width, height } = snapSize({
          w: initial.w + (x - origin.x) / grid.unit,
          h: initial.h + (y - origin.y + host.scrollTop - origin.scroll) / grid.step,
        }, targets, grid, free ? 0 : 6);
        // Preserve the untouched dimension on a purely horizontal or vertical drag.
        const adjustX = x !== origin.x;
        const adjustY = y + host.scrollTop !== origin.y + origin.scroll;
        if (!adjustX) targetSize.w = initial.w;
        if (!adjustY) targetSize.h = initial.h;
        for (const card of cards) {
          card.el.toggleAttribute('data-snap-x', adjustX && !!width && (card.id === width || card.id === id));
          card.el.toggleAttribute('data-snap-y', adjustY && !!height && (card.id === height || card.id === id));
        }
        slot.dataset.placement = Math.round(targetSize.w * grid.unit - (start.width - bounds.width)) + ' × ' +
          Math.round(targetSize.h * grid.step - (start.height - bounds.height));
        if (next.w !== targetSize.w || next.h !== targetSize.h) {
          next = targetSize;
          preview(arrange(sizedLayout(id, next), grid));
        }
      }
    };

    gesture.current = {
      id: e.pointerId,
      move(px, py, alt) {
        free = alt;
        x = px;
        y = py;
        if (!moved) {
          if (Math.hypot(x - origin.x, y - origin.y) < 4) return;
          moved = true;
          if (action === 'move') {
            Object.assign(tile.style, {
              transformOrigin: (origin.x - bounds.left) + 'px ' + (origin.y - bounds.top) + 'px',
              left: bounds.left + 'px', top: bounds.top + 'px',
              width: bounds.width + 'px', height: bounds.height + 'px' });
          }
          slot.dataset.action = action;
        }
        if (!animation) animation = requestAnimationFrame(() => update());
      },
      finish(commit) {
        if (animation) cancelAnimationFrame(animation);
        if (moved && commit) {
          update(false);
          if (action === 'move') move(id, target);
          else if (next.w !== initial.w || next.h !== initial.h) size(id, next);
          else preview(sizes);
        } else if (moved) preview(sizes);
        for (const { el } of cards) {
          el.style.removeProperty('order');
          delete el.dataset.snapX;
          delete el.dataset.snapY;
        }
        delete slot.dataset.placement;
        delete slot.dataset.action;
        tile.removeAttribute('style');
      },
    };
  }

  const events = (id: MeterId, action: Action) => ({
    onPointerDown: (e: PointerEvent<HTMLButtonElement>) => begin(e, id, action),
    onPointerMove: (e: PointerEvent) => {
      if (gesture.current?.id === e.pointerId) gesture.current.move(e.clientX, e.clientY, e.altKey);
    },
    onPointerUp: (e: PointerEvent) => {
      if (gesture.current?.id !== e.pointerId) return;
      gesture.current.move(e.clientX, e.clientY, e.altKey);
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
      <div className="meter-grid" ref={gridRef}>
        {enabled.map(id => {
          const { w, h } = sizes.get(id);
          const meter = meters[id];
          const options = settings[id];
          const average = 'cumulative' in options && options.cumulative === 'on';
          return (
            <section key={id} data-meter={id} aria-label={meter.name}
              style={{ width: basis(w, grid.columns), height: h * grid.step }}>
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
                  title="Drag to resize. Hold Alt to skip snapping. Use arrows to resize, Shift for one pixel." {...events(id, 'resize')}>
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
