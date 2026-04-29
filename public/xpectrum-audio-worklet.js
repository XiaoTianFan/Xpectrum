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

      if (message.type === 'load') {
        this.channels = message.channels || [];
        this.length = message.length || 0;
        this.position = Math.min(this.position, this.length);
        this.isPlaying = false;
        this.port.postMessage({ type: 'loaded', samples: this.position });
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

    for (let sampleIndex = 0; sampleIndex < frames; sampleIndex++) {
      if (this.position >= this.length) {
        for (let channelIndex = 0; channelIndex < output.length; channelIndex++) {
          output[channelIndex].fill(0, sampleIndex);
        }

        this.isPlaying = false;
        this.port.postMessage({ type: 'ended', samples: this.length });
        return true;
      }

      for (let channelIndex = 0; channelIndex < output.length; channelIndex++) {
        const sourceChannel = this.channels[Math.min(channelIndex, this.channels.length - 1)];
        output[channelIndex][sampleIndex] = sourceChannel?.[this.position] || 0;
      }

      this.position++;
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
