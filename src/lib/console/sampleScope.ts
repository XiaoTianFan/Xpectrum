// Only the open sample display requests positions. Both stopped keyboard
// monitoring and transport playback can own the audio clock.
export type SamplePositions = { track: string; frames: Int32Array };
type Watch = (track?: string) => void;
const clocks = new Set<Watch>();
let owner: { track: string; draw: (frames?: Int32Array) => void };
export function subscribeSample(request: Watch) {
  clocks.add(request);
  if (owner) request(owner.track);
  return () => {
    clocks.delete(request);
  };
}
export function observeSample(track: string, draw: (frames?: Int32Array) => void) {
  const connection = (owner = { track, draw });
  for (const cb of clocks) cb(track);
  return () => {
    if (owner !== connection) return;
    owner = undefined;
    for (const cb of clocks) cb(undefined);
  };
}
export function displaySample(data?: SamplePositions) {
  if (!data) owner?.draw();
  else if (owner?.track === data.track) owner.draw(data.frames);
}
