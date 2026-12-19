import { place, shiftedY, type Placement } from './dsp/region';
import { normalizedToFrequency, type NormalizedPoint } from './spectrogramView';

// The grab point can be anywhere in the shape. Follow that frequency on
// the mel scale rather than scaling distances from the top of the canvas.
export function dragPlacement(
  p: Placement,
  from: NormalizedPoint,
  to: NormalizedPoint,
  startX: number,
  span: number,
  tap: boolean,
) {
  const { clip, offset, bins } = p;
  const { length, sampleRate, numberOfChannels } = clip.audio;
  const center = (clip.start + clip.end) / 2;
  const dx = tap ? (startX + to.x * span) * length - center : offset + (to.x - from.x) * length * span;
  if (clip.full) return place(p, dx, 0);
  const pane = Math.min(numberOfChannels - 1, Math.floor(from.y * numberOfChannels));
  const anchor = tap ? (shiftedY(p, clip.top) + shiftedY(p, clip.bottom)) / 2 : from.y * numberOfChannels - pane;
  const here = to.y * numberOfChannels - pane;
  const hz = normalizedToFrequency(here, sampleRate) - normalizedToFrequency(anchor, sampleRate);
  return place(p, dx, bins + hz / clip.step);
}
