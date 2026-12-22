import type { followCursor } from '../videoSync';
import { session, useConsole } from './session';
import { transport, useTransport } from './transport';
import { videoCursor } from './video';

export const consoleLooping = () => session().project.loop;

// Drive the picture from the actual Console sample clock, independently of
// which Editor source is selected. Never push decoder timestamps into audio.
export function consoleCursor(id: number): typeof followCursor {
  return (update) => {
    const current = () => session().project.videos?.find((v) => v.source === id && v.enabled);
    let lane = current();
    let last = -Infinity;
    let running = false;
    const refresh = (wake = false) => {
      if (!lane) return;
      const { phase, seconds } = transport();
      const { inside, time } = videoCursor(lane, seconds);
      const moving = inside && !document.hidden && (phase === 'playing' || phase === 'recording');
      if (!wake && moving === running && time === last) return;
      const jump = wake || moving !== running || time < last || time - last > 0.065;
      update(time, moving, jump, 1);
      last = time;
      running = moving;
    };
    const clock = useTransport.subscribe((state, previous) => {
      if (state.phase !== previous.phase || state.seconds !== previous.seconds) refresh();
    });
    const clips = useConsole.subscribe((state, previous) => {
      if (state.project.videos === previous.project.videos) return;
      const next = current();
      if (next === lane) return;
      lane = next;
      refresh(true);
    });
    const visibility = () => refresh(true);
    document.addEventListener('visibilitychange', visibility);
    refresh(true);
    return () => {
      clock();
      clips();
      document.removeEventListener('visibilitychange', visibility);
    };
  };
}
