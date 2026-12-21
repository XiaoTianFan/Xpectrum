// A silent analysis tap. Only audio is copied. There is no feedback path
// from a microphone or shared tab to the listener's speakers.
class XpectrumLiveInput extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.channels = options?.processorOptions?.channels;
    this.missing = 0;
    this.size = 128 * Math.max(1, Math.round(sampleRate / 25 / 128));
    this.pool = Array.from({ length: 4 }, () => this.allocate());
    this.position = 0;
    this.port.onmessage = ({ data }) => {
      if (this.pool.length < 4) this.pool.push(data.length ? data : this.allocate());
    };
  }

  allocate() {
    return [new Float32Array(this.size), new Float32Array(this.size)];
  }

  process(inputs) {
    const input = inputs[0];
    if (!input?.length) return true;
    const channels = this.channels;
    const left = input[channels?.[0] ?? 0];
    const right = channels ? input[channels[1] ?? channels[0]] : input[1] || left;
    if (!left || !right) {
      this.missing += input[0].length;
      if (this.missing < sampleRate / 4) return true;
      this.port.postMessage({ missing: true });
      return false;
    }
    this.missing = 0;
    let offset = 0;
    while (offset < input[0].length && this.pool.length) {
      const block = this.pool[0];
      const count = Math.min(input[0].length - offset, this.size - this.position);
      for (let c = 0; c < 2; c++) {
        const channel = c ? right : left;
        for (let j = 0; j < count; j++) block[c][this.position + j] = channel[offset + j];
      }
      this.position += count;
      offset += count;
      if (this.position === this.size) {
        this.position = 0;
        this.pool.shift();
        this.port.postMessage({ block, mono: (channels || input).length === 1 }, block.map(x => x.buffer));
      }
    }
    return true;
  }
}

registerProcessor('xpectrum-live-input', XpectrumLiveInput);
