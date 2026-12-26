import { useEffect, useMemo, useState, type RefObject } from 'react';
import { useTransport, transport, mixRate } from '../../lib/console/transport';
import { resolveInsert } from '../../lib/console/rack';
import { InsertAutomation } from '../../lib/console/rackMotion';
import type { Strip } from '../../lib/console/model';

// There is one console clock. Coalesce its ticks into one paint for just
// the visible strips. After playback stops, only the decay needs frames.
type Paint = (now: number) => boolean;
const painters = new Map<Element, Paint>();
const visible = new Set<Paint>();
let observer: IntersectionObserver,
  unsubscribe: () => void,
  frame = 0;
export function schedule() {
  if (frame || !visible.size) return;
  frame = requestAnimationFrame((now) => {
    frame = 0;
    let decay = false;
    for (const paint of visible) if (paint(now)) decay = true;
    if (decay) schedule();
  });
}
export function watchMeter(el: Element, paint: Paint) {
  if (!painters.size) {
    observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        const draw = painters.get(entry.target);
        if (draw) {
          if (entry.isIntersecting) visible.add(draw);
          else visible.delete(draw);
        }
      }
      schedule();
    });
    unsubscribe = useTransport.subscribe(schedule);
  }
  painters.set(el, paint);
  observer.observe(el);
  return () => {
    observer.unobserve(el);
    painters.delete(el);
    visible.delete(paint);
    if (!painters.size) {
      observer.disconnect();
      unsubscribe();
      cancelAnimationFrame(frame);
      frame = 0;
    }
  };
}

// Keep automated controls and the strip EQ at the playhead, even when
// paused or scrubbing in silence. Only visible racks with active lanes
// need React updates, capped at 12 Hz by default. The plugin scope runs separately.
export function useMixerTime(active: boolean, owner?: RefObject<HTMLElement>, hz = 12) {
  const [time, setTime] = useState(() => transport().seconds);
  useEffect(() => {
    if (!active) return;
    let last = -Infinity;
    const tick = () => {
      const { seconds, phase } = transport();
      if (phase !== 'playing' || Math.abs(seconds - last) >= 1 / hz) {
        last = seconds;
        setTime(seconds);
      }
      return false;
    };
    tick();
    return owner?.current ? watchMeter(owner.current, tick) : useTransport.subscribe(tick);
  }, [active, owner, hz]);

  return time;
}
export function useSendTime(strip: Strip, owner?: RefObject<HTMLElement>) {
  const active = useMemo(
    () => Object.keys(strip.curves).some((k) => k.startsWith('send.') && strip.curves[k]?.length > 1),
    [strip.curves],
  );
  return useMixerTime(active, owner);
}
export function useInsertValues(strip: Strip, owner?: RefObject<HTMLElement>) {
  const rate = useTransport((s) => s.rate) || mixRate();
  const motion = useMemo(() => new InsertAutomation(strip.curves, rate), [strip.curves, rate]);
  const changing = useMemo(
    () => motion.active && Object.keys(strip.curves).some((k) => k.startsWith('fx.') && strip.curves[k]?.length > 1),
    [strip.curves, motion],
  );
  const time = useMixerTime(changing, owner);
  return useMemo(() => {
    const fx = resolveInsert(strip.fx);
    if (motion.active) motion.segment(Math.round(time * rate), fx, { ...fx }, false);
    return fx;
  }, [motion, strip.fx, time, rate]);
}
