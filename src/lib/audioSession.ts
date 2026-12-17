// The session category belongs to the whole page, not to an AudioContext.
// A live input and the file player must never compete for it.
type Owner = { kind: 'playback' | 'capture'; stop: () => void };
let owner: Owner | undefined;

function requestType(type: 'playback' | 'auto') {
  try {
    // Safari exposes the Audio Session API. Other browsers may omit it
    // or restrict changes in embedded documents.
    const session = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
    if (session) session.type = type;
  } catch {
    // Routing is optional. Keep using the browser's default output.
  }
}

export function claimAudioSession(kind: Owner['kind'], stop: () => void) {
  if (owner?.stop === stop) return;
  owner?.stop();
  owner = { kind, stop };
  // Let the browser select an input category only during explicit capture.
  requestType(kind === 'playback' ? 'playback' : 'auto');
}

export function releaseAudioSession(stop: () => void) {
  if (owner?.stop !== stop) return;
  owner = undefined;
  requestType('auto');
}

export function stopLiveInput() {
  if (owner?.kind === 'capture') owner.stop();
}

// A late microphone grant or an interruption can change the native route.
// Restore media playback or the idle default, leaving any newer input alone.
export function restoreAudioSession() {
  if (owner?.kind !== 'capture') requestType(owner?.kind ?? 'auto');
}
