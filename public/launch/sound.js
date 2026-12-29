// Only the short demo renders are loaded. No editor code, model weights, mic
// access, or audio output session is needed to draw the sound on the page.
const recordings = new Map();
let context;
let decoder;
let active;
let messageTimeout;
let suspendTimer;
let claimedOutput = false;

// Give explicit demo playback the same media route as the studio on Safari.
// Scrolling, decoding samples and drawing meters must never claim the device.
function demoOutput(playing) {
  try {
    const session = navigator.audioSession;
    if (!session) return;
    if (playing && session.type === 'auto') {
      session.type = 'playback';
      claimedOutput = true;
    } else if (!playing && claimedOutput) {
      if (session.type === 'playback') session.type = 'auto';
      claimedOutput = false;
    }
  } catch {
    // Embedded documents may be restricted to the browser's default route.
  }
}

export function notice(message) {
  const box = document.querySelector('#notice');
  box.textContent = message;
  clearTimeout(messageTimeout);
  messageTimeout = setTimeout(() => {
    box.textContent = '';
  }, 4800);
}

function sample(name, seconds) {
  if (!recordings.has(name)) {
    const promise = fetch('/launch/sound/' + name + '.mp3')
      .then(async (response) => {
        if (!response.ok) throw Error('Could not fetch recording');
        const bytes = await response.arrayBuffer();
        // Use a device-independent rate to align all four stems and both chimes.
        decoder ??= new OfflineAudioContext(2, 1, 48000);
        const raw = await decoder.decodeAudioData(bytes);
        // All seven local MP3s are 48 kHz LAME encodes. Some WebKit decoders
        // keep the 576 encoder + 529 decoder delay samples and frame padding.
        // Never shift gapless decodes or the user's own recordings.
        const frames = Math.round(seconds * raw.sampleRate);
        const delay = 1105;
        if (raw.length - frames < delay) return raw;
        const trimmed = decoder.createBuffer(raw.numberOfChannels, frames, raw.sampleRate);
        for (let c = 0; c < raw.numberOfChannels; ++c) {
          trimmed.copyToChannel(raw.getChannelData(c).subarray(delay, delay + frames), c);
        }
        return trimmed;
      })
      .catch((error) => {
        recordings.delete(name);
        throw error;
      });
    recordings.set(name, promise);
  }
  return recordings.get(name);
}

export function silence() {
  active?.pause();
}

export const linear = (db) => 10 ** (db / 20);
const format = (seconds) => '0:' + seconds.toFixed(2).padStart(5, '0');

function ramp(param, value, duration = 0.014) {
  const now = context.currentTime;
  param.cancelScheduledValues(now);
  param.setValueAtTime(param.value, now);
  param.linearRampToValueAtTime(value, now + duration);
}

export class Loop {
  constructor({ section, name, seconds, files, gains, loaded, changed }) {
    this.name = name;
    this.seconds = seconds;
    this.files = files;
    this.gains = gains;
    this.loaded = loaded;
    this.changed = changed;
    this.position = 0;
    this.nodes = [];
    this.revision = 0;
    this.playing = false;
    const transport = section.querySelector('.transport');
    const button = document.createElement('button');
    button.className = 'round';
    button.innerHTML = '<svg aria-hidden="true"><use href="#play"/></svg>';
    transport.append(button);
    this.button = button;
    const slider = section.querySelector('.scrub');
    if (slider) {
      if (!slider.hasAttribute('data-no-counter')) {
        this.time = document.createElement('span');
        this.time.className = 'time';
        transport.append(this.time);
      }
      slider.addEventListener('input', () => this.seek(slider.valueAsNumber));
      this.slider = slider;
      this.lane = slider.parentElement;
    }
    button.addEventListener('click', () => {
      if (active === this) this.pause();
      else this.play();
    });
    this.update();
    this.drawTime();
  }

  load() {
    // Memoize decoded buffers. If a request fails, an explicit Play retries.
    this.task ??= Promise.all(this.files.map((file) => sample(file, this.seconds)))
      .then((buffers) => {
        this.buffers = buffers;
        this.loaded?.(buffers);
        return buffers;
      })
      .catch((err) => {
        this.task = undefined;
        throw err;
      });
    return this.task;
  }

  update() {
    const busy = !this.playing && active === this;
    this.button.setAttribute('aria-busy', String(busy));
    this.button.setAttribute(
      'aria-label',
      (busy ? 'Cancel loading ' : this.playing ? 'Pause ' : 'Play ') + this.name,
    );
    this.button.querySelector('use').setAttribute('href', this.playing ? '#pause' : '#play');
    this.changed?.();
  }

  async play() {
    silence();
    clearTimeout(suspendTimer);
    active = this;
    const version = ++this.revision;
    this.update();
    try {
      // Resume in the actual click handler, before any network work (iOS).
      demoOutput(true);
      context ??= new AudioContext();
      // With no output device Firefox can leave resume() pending indefinitely.
      // Keep network loading independent from this device timeout.
      const wake = context.resume();
      const timeout = setTimeout(() => {
        if (version !== this.revision || context?.state === 'running') return;
        this.pause();
        context?.close().catch(() => {});
        context = undefined;
        notice('Audio output is unavailable. Check your speakers or headphones and press Play to retry.');
      }, 8000);
      await Promise.all([wake.finally(() => clearTimeout(timeout)), this.load()]);
      if (version !== this.revision) return;
      if (this.position >= this.seconds) this.position = 0;
      this.start();
      this.playing = true;
      this.update();
    } catch {
      if (version !== this.revision) return;
      this.pause();
      notice('Couldn’t play this sample. Check your connection and press Play to retry.');
    }
  }

  start() {
    const time = context.currentTime + 0.012;
    const offset = this.position;
    const gains = this.gains();
    this.buffers.forEach((buffer, index) => {
      const source = context.createBufferSource();
      const gain = context.createGain();
      source.buffer = buffer;
      source.loop = true;
      source.loopStart = 0;
      source.loopEnd = Math.min(this.seconds, buffer.duration);
      source.connect(gain).connect(context.destination);
      gain.gain.setValueAtTime(0, time);
      gain.gain.linearRampToValueAtTime(gains[index], time + 0.008);
      source.start(time, offset);
      this.nodes.push({ source, gain });
    });
    this.started = time;
    this.offset = offset;
  }

  level() {
    const gains = this.gains();
    this.nodes.forEach(({ gain }, i) => ramp(gain.gain, gains[i]));
  }

  stop() {
    for (const { source, gain } of this.nodes) {
      ramp(gain.gain, 0, 0.01);
      source.stop(context.currentTime + 0.015);
    }
    this.nodes.length = 0;
  }

  pause() {
    ++this.revision;
    if (this.playing) this.tick();
    this.stop();
    this.playing = false;
    if (active === this) {
      active = undefined;
      demoOutput(false);
      // Finish the short release ramp before yielding the audio device.
      suspendTimer = setTimeout(() => {
        if (!active && context?.state === 'running') context.suspend().catch(() => {});
      }, 120);
    }
    this.update();
  }

  seek(seconds) {
    this.position = seconds;
    if (this.playing) {
      this.stop();
      if (seconds >= this.seconds) this.position = 0;
      this.start();
    }
    this.drawTime();
    this.changed?.();
  }

  tick() {
    if (!this.playing) return;
    this.position = (this.offset + Math.max(0, context.currentTime - this.started)) % this.seconds;
    this.drawTime();
  }

  drawTime() {
    if (!this.slider) return;
    this.lane.style.setProperty('--at', (this.position / this.seconds) * 100 + '%');
    this.slider.value = this.position;
    this.slider.setAttribute('aria-valuetext', this.position.toFixed(2) + ' seconds');
    if (this.time) this.time.textContent = format(this.position);
  }
}
