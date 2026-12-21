import { constraints, devices, inputChannels } from '../console/devices';
import { claimAudioSession, releaseAudioSession, restoreAudioSession } from '../audioSession';
import type { MeterEngine } from './engine';

export type LiveKind = 'system' | 'microphone';
export type CaptureStatus = {
  kind: LiveKind;
  rate?: number;
  error?: string;
  muted?: boolean;
};

export function canShareAudio() {
  return !!navigator.mediaDevices?.getDisplayMedia && !!window.AudioWorkletNode;
}

export function canUseMicrophone() {
  return !!navigator.mediaDevices?.getUserMedia && !!window.AudioWorkletNode;
}

function message(error: unknown, kind: LiveKind) {
  const name = error instanceof DOMException ? error.name : '';
  const label = kind === 'system' ? 'Audio sharing' : 'Microphone access';
  if (name === 'NotAllowedError' || name === 'AbortError') {
    return label + ' was cancelled or blocked. You can try again or open a file.';
  }
  if (name === 'NotFoundError') return 'No available audio input was found. Check your device or open a file.';
  if (name === 'NotReadableError') return 'This audio input is busy or unavailable. Check the system permissions and try again.';
  return label + ' is unavailable in this browser. Try another input or open a file.';
}

function createInputContext(kind: LiveKind) {
  const {rate,latency} = devices();
  const selected: AudioContextOptions = kind === 'microphone' ? { latencyHint: latency, ...(rate && {sampleRate: rate}) } : {};
  // Chromium can run the analysis clock without acquiring an output device.
  // Other engines still get an input-only worklet with no speaker connection.
  if ('sinkId' in AudioContext.prototype) {
    try {
      const options: AudioContextOptions & { sinkId: { type: 'none' } } = { ...selected, sinkId: { type: 'none' } };
      return new AudioContext(options);
    } catch {
      // Some implementations only accept a device ID.
    }
  }
  return new AudioContext(selected);
}

// Must run directly from a click. A display-media picker requires a video
// track, but the graph receives an audio-only stream and never reads video.
export function startCapture(
  kind: LiveKind,
  engine: MeterEngine,
  report: (status: CaptureStatus | null) => void,
) {
  let closed = false;
  let stream: MediaStream | undefined;
  let context: AudioContext | undefined;
  let source: MediaStreamAudioSourceNode | undefined;
  let node: AudioWorkletNode | undefined;
  const release = (input: MediaStreamTrack) => {
    input.removeEventListener('ended', end);
    input.onmute = input.onunmute = null;
    input.stop();
  };
  const stop = (error?: string) => {
    if (closed) return;
    closed = true;
    window.removeEventListener('pagehide', end);
    stream?.getTracks().forEach(release);
    if (node) {
      node.onprocessorerror = null;
      node.port.onmessage = null;
      node.port.close();
      node.disconnect();
    }
    source?.disconnect();
    if (context && context.state !== 'closed') {
      void context.close().then(restoreAudioSession, restoreAudioSession);
    }
    releaseAudioSession(end);
    stream = context = source = node = undefined;
    report(error ? { kind, error } : null);
  };
  const end = () => stop();
  claimAudioSession('capture', end);
  window.addEventListener('pagehide', end);
  report({ kind });

  async function requestStream() {
    const audio = { echoCancellation: false, autoGainControl: false, noiseSuppression: false, channelCount: { ideal: 2 } };
    const options = {
      video: true, audio: { ...audio, suppressLocalAudioPlayback: false },
      systemAudio: 'include', selfBrowserSurface: 'exclude',
    } as const;
    const result = kind === 'system'
      ? await navigator.mediaDevices.getDisplayMedia(options)
      : await navigator.mediaDevices.getUserMedia({ audio: constraints(devices()), video: false });
    // A permission sheet may resolve after navigation or cancellation.
    if (closed) {
      result.getTracks().forEach(release);
      restoreAudioSession();
      return;
    }
    stream = result;
    // Disable the required display track immediately, even if Web Audio
    // is still waiting for an output device.
    for (const video of result.getVideoTracks()) video.enabled = false;
    for (const input of result.getTracks()) input.addEventListener('ended', end, { once: true });
  }

  async function connect() {
    try {
      const ctx = context = createInputContext(kind);
      // Start both during the gesture. A synchronous permission error must
      // also leave a rejection handler on the pending resume.
      await Promise.all([ctx.resume(), requestStream()]);
      if (closed) return;
      const track = stream.getAudioTracks()[0];
      if (!track || track.readyState === 'ended') {
        stop(kind === 'system'
          ? 'No audio was shared. Select a browser tab and enable “Share tab audio”, or choose a screen with system audio.'
          : 'No microphone audio was available. Check the selected input.');
        return;
      }
      await ctx.audioWorklet.addModule(`${import.meta.env.BASE_URL}xpectrum-live-input.js`);
      if (closed) return;
      const sink = node = new AudioWorkletNode(ctx, 'xpectrum-live-input', {
        numberOfInputs: 1, numberOfOutputs: 0,
        channelCount: 2, channelCountMode: kind === 'microphone' ? 'max' : 'clamped-max',
        processorOptions: { channels: kind === 'microphone' && devices().inputMap !== 'auto' ? inputChannels(devices().inputMap, 32) : null },
      });
      sink.onprocessorerror = () => stop('The live audio input stopped. Reconnect to resume metering.');
      sink.port.onmessage = ({ data }: MessageEvent<{ block: Float32Array[]; mono: boolean; missing?: boolean }>) => {
        if (closed) return;
        if (data.missing) {
          stop('The selected channel is unavailable. Select another microphone channel in Audio I/O.');
          return;
        }
        const { block, mono } = data;
        engine.accept(mono ? [block[0]] : block, ctx.sampleRate, recycled => {
          if (closed) return;
          if (mono && recycled.length) recycled.push(block[1]);
          sink.port.postMessage(recycled, recycled.map(s => s.buffer) as ArrayBuffer[]);
        });
      };
      source = ctx.createMediaStreamSource(new MediaStream([track]));
      source.connect(sink);
      const update = () => {
        if (!closed) report({ kind, rate: ctx.sampleRate, muted: track.muted });
      };
      track.onmute = track.onunmute = update;
      engine.reset();
      update();
    } catch (error) {
      stop(message(error, kind));
    }
  }
  void connect();
  return end;
}
