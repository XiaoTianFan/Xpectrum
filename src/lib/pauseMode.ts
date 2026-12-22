import { create } from 'zustand';

// A listening preference shared by both transports. Keep it out of the
// arrangement, command history, and the session sent to another musician.
export type PauseMode = 'stay' | 'return';
const key = 'xpectrum.pause-mode.v1';

function storedMode(): PauseMode {
  try {
    if (typeof window !== 'undefined' && window.localStorage.getItem(key) === 'return') return 'return';
  } catch {
    // Browsers may disable site storage in private windows.
  }
  return 'stay';
}

export const usePauseMode = create<PauseMode>(storedMode);
export const shouldReturn = () => usePauseMode.getState() === 'return';

export function setPauseMode(mode: PauseMode) {
  usePauseMode.setState(mode, true);
  try {
    if (typeof window !== 'undefined') window.localStorage.setItem(key, mode);
  } catch {
    // The choice is still shared by the transports for this visit.
  }
}
