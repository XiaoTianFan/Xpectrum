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
    return label + ' was cancelled or blocked. You can try again or upload a file.';
  }
  if (name === 'NotFoundError') return 'No available audio input was found. Check your device or upload a file.';
  if (name === 'NotReadableError') return 'This audio input is busy or unavailable. Check the system permissions and try again.';
  return label + ' is unavailable in this browser. Try another input or upload a file.';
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
    if (node) {
      node.port.onmessage = null;
      node.port.close();
      node.disconnect();
    }
    source?.disconnect();
    stream?.getTracks().forEach(release);
    if (context && context.state !== 'closed') void context.close().catch(() => {});
    stream = context = source = node = undefined;
    report(error ? { kind, error } : null);
  };
  const end = () => stop();
  window.addEventListener('pagehide', end);
  report({ kind });

  async function connect() {
    try {
      context = new AudioContext();
      const ctx = context;
      const resume = ctx.resume();
      const audio = { echoCancellation: false, autoGainControl: false, noiseSuppression: false, channelCount: { ideal: 2 } };
      const options = {
        video: true, audio: { ...audio, suppressLocalAudioPlayback: false },
        systemAudio: 'include', selfBrowserSurface: 'exclude',
      } as const;
      const request = kind === 'system'
        ? navigator.mediaDevices.getDisplayMedia(options)
        : navigator.mediaDevices.getUserMedia({ audio, video: false });
      // A permission sheet may resolve after navigation or cancellation.
      await Promise.all([resume, request.then(result => {
        if (closed) return result.getTracks().forEach(release);
        stream = result;
        // Disable the required display track immediately, even if Web Audio
        // is still waiting for an output device.
        for (const video of result.getVideoTracks()) video.enabled = false;
        for (const input of result.getTracks()) input.addEventListener('ended', end, { once: true });
      })]);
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
        numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1],
        channelCount: 2, channelCountMode: 'clamped-max',
      });
      sink.onprocessorerror = () => stop('The live audio input stopped. Reconnect to resume metering.');
      sink.port.onmessage = ({ data }: MessageEvent<{ block: Float32Array[]; mono: boolean }>) => {
        if (closed) return;
        const { block, mono } = data;
        engine.accept(mono ? [block[0]] : block, ctx.sampleRate, recycled => {
          if (closed) return;
          if (mono && recycled.length) recycled.push(block[1]);
          sink.port.postMessage(recycled, recycled.map(s => s.buffer) as ArrayBuffer[]);
        });
      };
      source = ctx.createMediaStreamSource(new MediaStream([track]));
      source.connect(sink).connect(ctx.destination);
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
