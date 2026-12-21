// State is allocated on parameter messages only. Crossfade between
// complete cascades so moving EQ handles cannot destabilize an IIR pole.
function makeEQ(filters, channels) {
  return filters?.length ? Array.from({ length: channels }, () =>
    filters.map(values => [...values, 0, 0])) : null;
}

function filterSample(filters, input) {
  if (!filters) return input;
  let x = input;
  for (let j = 0; j < filters.length; j++) {
    const f = filters[j];
    const y = f[0]*x + f[5];
    f[5] = f[1]*x - f[3]*y + f[6];
    f[6] = f[2]*x - f[4]*y;
    x = y;
  }
  return x;
}

class XpectrumPlaybackProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();

    this.channels = [];
    this.pages = null;
    this.pageSize = 0;
    this.queue = null;
    this.length = 0;
    this.ranges = null;
    this.position = 0;
    this.isPlaying = false;
    this.reportSize = Math.round((typeof sampleRate === 'number' ? sampleRate : 48000) / 25);
    this.reportStart = 0;
    this.session = 0;
    this.gain = this.target = 1;
    this.ramp = 0;
    this.rampSize = Math.round((typeof sampleRate === 'number' ? sampleRate : 48000) * .005);
    this.peaks = new Float32Array(options?.outputChannelCount?.[0] ?? 2);

    this.port.onmessage = (event) => {
      const message = event.data;

      if (message.type === 'eq') {
        if (message.session !== this.session) return;
        const next = makeEQ(message.eq, this.peaks.length);
        // A drag can send several changes inside one crossfade. Keep
        // playing that transition and coalesce further messages.
        if (this.fade) this.pendingEQ = next;
        else this.changeEQ(next);
        return;
      }

      if (message.type === 'gain') {
        if (message.session === this.session && Number.isFinite(message.gain) && message.gain !== this.target) {
          this.target = message.gain;
          this.ramp = this.rampSize;
        }
        return;
      }

      if (message.type === 'unload') {
        this.channels = [];
        this.pages = null;
        this.queue = null;
        this.length = this.position = this.reportStart = 0;
        this.ranges = null;
        this.isPlaying = false;
        return;
      }

      if (message.type === 'load') {
        this.queue = null;
        this.channels = message.channels || [];
        this.pages = message.pages || null;
        this.pageSize = message.pageSize || 0;
        this.ranges = null;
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
        // During A/B switching the UI may be several audio quanta behind.
        // Adopt the new PCM at the next unplayed frame in one message.
        // A normal seek, resume or change of speed still uses its own offset.
        const follow = message.continueSession !== undefined && message.continueSession === this.session;
        const offset = message.offsetSamples || 0;
        if (message.pages) {
          this.length = message.length;
          this.channels = [];
          this.pages = message.pages;
          this.pageSize = message.pageSize;
          this.queue = null;
        } else if (message.streamLength) {
          this.pages = null;
          this.length = message.streamLength;
          this.channels = [];
          this.queue = message.blocks || [];
        } else if (this.queue) {
          this.queue.length = 0;
          this.isPlaying = false;
        }
        this.session = message.session;
        // Change clips and their trims in one render quantum. A boosted
        // quiet take must never lend its gain to the next loud take.
        this.eq = makeEQ(message.eq, this.peaks.length);
        this.oldEQ = null;
        this.pendingEQ = undefined;
        this.fade = 0;
        this.gain = this.target = message.gain ?? 1;
        this.ramp = 0;
        this.peaks.fill(0);
        this.position = clampSample(follow ? this.position + (message.shift || 0) : offset, this.length);
        // Visible reference tracks were measured on the same timeline. Pass
        // their unreported tail along once, including across a loop boundary.
        this.reportStart = follow && message.compare ? Math.min(offset, this.position) : this.position;
        // Resident files are read directly from the original planes. Streamed
        // blocks already contain the selected audio in playback order.
        this.ranges = message.ranges || null;
        this.rangeIndex = 0;
        this.cycleStart = 0;
        while (this.ranges && this.ranges[this.rangeIndex + 1]?.offset <= this.position) this.rangeIndex++;
        this.isPlaying = message.type === 'play';
        if (follow) {
          // Even a very late switch must never replay an expired block.
          while (this.queue?.length && this.queue[0].start + this.queue[0].channels[0].length <= this.position) {
            this.recycle();
          }
          if (this.position !== offset) this.report('position');
        }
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

  changeEQ(next) {
    if (!this.eq && !next) return;
    if (this.eq && next) {
      // Preserve the state of unchanged sections, even when enabling
      // a band changes their indices. Never reuse a changed pole.
      let search = 0;
      const previous = this.eq[0];
      let unchanged = previous.length === next[0].length;
      for (let j = 0; j < next[0].length; j++) {
        const f = next[0][j];
        let k = search;
        for (; k < previous.length; k++) {
          const g = previous[k];
          if (f[0] === g[0] && f[1] === g[1] && f[2] === g[2] && f[3] === g[3] && f[4] === g[4]) break;
        }
        if (k !== j || k === previous.length) unchanged = false;
        if (k === previous.length) continue;
        for (let c = 0; c < next.length; c++) {
          next[c][j][5] = this.eq[c][k][5];
          next[c][j][6] = this.eq[c][k][6];
        }
        search = k + 1;
      }
      if (unchanged) return;
    }
    this.oldEQ = this.eq;
    this.eq = next;
    this.fade = this.rampSize;
  }

  // Report exact ranges instead of copying PCM or computing spectra on the
  // real-time thread. The page owns the same samples in immutable pages.
  report(type) {
    this.port.postMessage({ type, session: this.session, samples: this.position, playedFrom: this.reportStart, peaks: this.peaks });
    this.peaks.fill(0);
    this.reportStart = this.position;
  }

  recycle() {
    const { channels } = this.queue.shift();
    this.port.postMessage({ type: 'consumed', session: this.session, channels }, channels.map(s => s.buffer));
  }

  process(_, outputs) {
    const output = outputs[0];
    if (!output) return true;

    if (!this.isPlaying || this.length === 0) {
      clearOutput(output);
      if (outputs[1]) clearOutput(outputs[1]);
      return true;
    }

    const frames = output[0]?.length || 0;

    let written = 0;
    // Only advance for available PCM. A late block yields silence until it
    // arrives, without skipping samples or reporting them to the meters.
    const end = this.ranges ? Infinity : this.length;
    while (written < frames && this.position < end) {
      const block = this.queue?.[0];
      const range = this.ranges?.[this.rangeIndex];
      const sample = range
        ? range.start + (this.position - this.cycleStart - range.offset)
        : this.position - (block ? block.start : 0);
      const page = this.pages ? Math.floor(sample / this.pageSize) : 0;
      const channels = this.pages ? this.pages[page] : block ? block.channels : this.channels;
      if (!channels?.length) break;
      const offset = this.pages ? sample - page * this.pageSize : sample;
      const limit = channels[0].length;
      const count = Math.min(frames - written, limit - offset, range ? range.end - sample : Infinity);
      if (block && offset >= limit) {
        this.recycle();
        continue;
      }
      if (offset < 0 || count <= 0) break;
      // Smooth manual adjustments over 5 ms. Accumulate per-channel
      // post-gain peaks while writing, without a second pass or audio node.
      const ramp = Math.min(count, this.ramp);
      const step = ramp ? (this.target - this.gain) / this.ramp : 0;
      for (let channel = 0; channel < output.length; channel++) {
        const source = channels[Math.min(channel, channels.length - 1)];
        const dest = output[channel];
        const dry = outputs[1]?.[channel];
        let peak = this.peaks[channel];
        for (let i = 0; i < count; i++) {
          const gain = i < ramp ? this.gain + step * (i + 1) : this.target;
          const raw = source[offset + i];
          let filtered = this.eq ? filterSample(this.eq[channel], raw) : raw;
          if (i < this.fade) {
            const old = filterSample(this.oldEQ?.[channel], raw);
            filtered += (old - filtered) * (this.fade - i - 1) / this.rampSize;
          }
          const value = filtered * gain;
          dest[written + i] = value;
          if (dry) dry[written + i] = raw * gain;
          peak = Math.max(peak, Math.abs(value));
        }
        this.peaks[channel] = peak;
      }
      if (this.fade) {
        this.fade = Math.max(0, this.fade - count);
        if (!this.fade) {
          this.oldEQ = null;
          if (this.pendingEQ !== undefined) {
            this.changeEQ(this.pendingEQ);
            this.pendingEQ = undefined;
          }
        }
      }
      this.ramp -= ramp;
      this.gain = this.ramp ? this.gain + step * ramp : this.target;
      this.position += count;
      written += count;
      // Continue filling this very render quantum across a selection edge.
      // Never wait for the UI or emit a position message per wrap.
      if (range && sample + count === range.end) {
        this.rangeIndex++;
        if (this.rangeIndex === this.ranges.length) {
          this.rangeIndex = 0;
          this.cycleStart = this.position;
        }
      }
      if (block && offset + count === channels[0].length) this.recycle();
    }
    if (written < frames) for (const bus of outputs) for (const channel of bus) channel.fill(0, written);
    if (this.position === end) {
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
