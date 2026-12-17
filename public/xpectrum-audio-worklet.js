class XpectrumPlaybackProcessor extends AudioWorkletProcessor {
  constructor() {
    super();

    this.channels = [];
    this.queue = null;
    this.length = 0;
    this.position = 0;
    this.isPlaying = false;
    this.reportSize = Math.round((typeof sampleRate === 'number' ? sampleRate : 48000) / 25);
    this.reportStart = 0;
    this.session = 0;

    this.port.onmessage = (event) => {
      const message = event.data;

      if (message.type === 'unload') {
        this.channels = [];
        this.queue = null;
        this.length = this.position = this.reportStart = 0;
        this.isPlaying = false;
        return;
      }

      if (message.type === 'load') {
        this.queue = null;
        this.channels = message.channels || [];
        this.length = message.length || 0;
        this.reportStart = this.position = Math.min(this.position, this.length);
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

      if (message.type === 'play' || message.type === 'seek') {
        if (message.streamLength) {
          this.length = message.streamLength;
          this.channels = [];
          this.queue = [];
        } else if (this.queue) {
          this.queue.length = 0;
          this.isPlaying = false;
        }
        this.session = message.session;
        this.position = clampSample(message.offsetSamples || 0, this.length);
        this.reportStart = this.position;
        if (message.type === 'play') this.isPlaying = true;
        return;
      }

      if (message.type === 'block') {
        if (this.queue && message.session === this.session && this.isPlaying) this.queue.push(message);
        return;
      }

      if (message.type === 'pause') {
        this.isPlaying = false;
        if (this.queue) this.queue.length = 0;
        if (this.position !== this.reportStart) this.report('position');
      }
    };
  }

  // Report exact ranges instead of copying PCM or computing spectra on the
  // real-time thread. The page owns the same samples in immutable pages.
  report(type) {
    this.port.postMessage({ type, session: this.session, samples: this.position, playedFrom: this.reportStart });
    this.reportStart = this.position;
  }

  process(_, outputs) {
    const output = outputs[0];
    if (!output) return true;

    if (!this.isPlaying || this.length === 0) {
      clearOutput(output);
      return true;
    }

    const frames = output[0]?.length || 0;

    let written = 0;
    // Only advance for available PCM. A late block yields silence until it
    // arrives, without skipping samples or reporting them to the meters.
    while (written < frames && this.position < this.length) {
      const block = this.queue?.[0];
      const channels = block ? block.channels : this.channels;
      if (!channels.length) break;
      const offset = this.position - (block ? block.start : 0);
      const count = Math.min(frames - written, channels[0].length - offset);
      if (offset < 0 || count <= 0) break;
      for (let channel = 0; channel < output.length; channel++) {
        const source = channels[Math.min(channel, channels.length - 1)];
        const dest = output[channel];
        for (let i = 0; i < count; i++) dest[written + i] = source[offset + i];
      }
      this.position += count;
      written += count;
      if (block && offset + count === channels[0].length) {
        this.queue.shift();
        this.port.postMessage({ type: 'consumed', session: this.session, channels }, channels.map(s => s.buffer));
      }
    }
    if (written < frames) for (const channel of output) channel.fill(0, written);
    if (this.position === this.length) {
      this.isPlaying = false;
      this.report('ended');
      return true;
    }

    if (this.position - this.reportStart >= this.reportSize) this.report('position');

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
