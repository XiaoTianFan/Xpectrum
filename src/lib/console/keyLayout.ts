import { blackKey } from './instrument';
import { clamp } from './model';

// White-key widths are the unit of travel. A pitch index would make the
// keyboard accelerate across E/F and B/C and jump when crossing a black key.
export const whiteSpan = 15;
let whites = 0;
const keys = Array.from({ length: 128 }, (_, pitch) => {
  const black = blackKey(pitch);
  const width = black ? 0.62 : 1;
  const left = black ? whites - width / 2 : whites++;
  return { pitch, black, width, left };
});
export const lastPosition = whites - whiteSpan;
export function visibleKeys(position: number) {
  return keys.filter((k) => k.left + k.width > position && k.left < position + whiteSpan);
}
export function keyPosition(start: number, dx: number, width: number) {
  return clamp(start - (dx * whiteSpan) / Math.max(1, width), 0, lastPosition);
}
// The A row of the typing keyboard starts on a visible C. Leave the
// fractional position alone when changing the typing octave. Switch after
// D# at the far end of the next typing range has entered the viewport.
export function typingBase(position: number) {
  return clamp(Math.ceil((position - 0.8) / 7) * 12, 0, 108);
}
