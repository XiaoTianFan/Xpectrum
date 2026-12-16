class XpectrumPlaybackProcessor extends AudioWorkletProcessor {
  constructor() {
    super();

    this.channels = [];
    this.length = 0;
    this.position = 0;
    this.isPlaying = false;
    this.reportCountdown = 0;

    this.port.onmessage = (event) => {
      const message = event.data;

      if (message.type === 'unload') {
        this.channels = [];
        this.length = this.position = 0;
        this.isPlaying = false;
        return;
      }

      if (message.type === 'load') {
        this.channels = message.channels || [];
        this.length = message.length || 0;
        this.position = Math.min(this.position, this.length);
        this.isPlaying = false;
        this.port.postMessage({ type: 'loaded', samples: this.position });
        return;
      }

      if (message.type === 'patch') {
        for (const { channel, offset, samples } of message.patches) {
          this.channels[channel].set(samples, offset);
        }
        return;
      }

      if (message.type === 'play') {
        this.position = clampSample(message.offsetSamples || 0, this.length);
        this.isPlaying = true;
        this.port.postMessage({ type: 'position', samples: this.position });
        return;
      }

      if (message.type === 'pause') {
        this.isPlaying = false;
        this.port.postMessage({ type: 'position', samples: this.position });
        return;
      }

      if (message.type === 'seek') {
        this.position = clampSample(message.offsetSamples || 0, this.length);
        this.port.postMessage({ type: 'position', samples: this.position });
      }
    };
  }

  process(_, outputs) {
    const output = outputs[0];
    if (!output) return true;

    if (!this.isPlaying || this.channels.length === 0 || this.length === 0) {
      clearOutput(output);
      return true;
    }

    const frames = output[0]?.length || 0;

    const count = Math.min(frames, this.length - this.position);
    // One bounds check per channel, with no views allocated on the audio thread.
    for (let channel = 0; channel < output.length; channel++) {
      const source = this.channels[Math.min(channel, this.channels.length - 1)];
      const dest = output[channel];
      for (let i = 0; i < count; i++) dest[i] = source[this.position + i];
      if (count < frames) dest.fill(0, count);
    }
    this.position += count;
    if (this.position === this.length) {
      this.isPlaying = false;
      this.port.postMessage({ type: 'ended', samples: this.length });
      return true;
    }

    this.reportCountdown--;
    if (this.reportCountdown <= 0) {
      this.reportCountdown = 16;
      this.port.postMessage({ type: 'position', samples: this.position });
    }

    return true;
  }
}

function clearOutput(output) {
  for (const channel of output) {
    channel.fill(0);
  }
}

function clampSample(sample, length) {
  if (!Number.isFinite(sample)) return 0;
  return Math.max(0, Math.min(length, Math.floor(sample)));
}

registerProcessor('xpectrum-playback-processor', XpectrumPlaybackProcessor);
