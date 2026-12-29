import { clamp, fit, mix } from './thread.js';

const { sin, cos, PI } = Math;
const tau = 2 * PI;
const orange = '#ff663a';

// Derive each view from the playing PCM block. This also works for a still
// frame before playback, without ever opening an output device on scroll.
class Spectrum {
  constructor() {
    this.n = 4096;
    const table = (fn) => Float32Array.from({ length: this.n }, (_, i) => fn((i * tau) / this.n));
    this.cos = table(cos);
    this.sin = table(sin);
    this.real = new Float32Array(this.n);
    this.imag = new Float32Array(this.n);
    this.reverse = new Uint16Array(this.n);
    for (let i = 1; i < this.n; i++) this.reverse[i] = (this.reverse[i >> 1] >> 1) | (((i & 1) * this.n) / 2);
    this.bins = new Float32Array(128);
  }
  measure(left, right, end, rate) {
    const { n, reverse, real, imag, bins } = this;
    for (let i = 0; i < n; i++) {
      const index = (end + left.length - n + i) % left.length;
      real[reverse[i]] = (left[index] + right[index]) * 0.25 * (1 - this.cos[i]);
    }
    imag.fill(0);
    for (let window = 2; window <= n; window *= 2) {
      const half = window / 2;
      for (let offset = 0; offset < n; offset += window) {
        for (let k = 0; k < half; k++) {
          const a = offset + k,
            b = a + half,
            j = (k * n) / window;
          const x = real[b] * this.cos[j] + imag[b] * this.sin[j];
          const y = imag[b] * this.cos[j] - real[b] * this.sin[j];
          real[b] = real[a] - x;
          imag[b] = imag[a] - y;
          real[a] += x;
          imag[a] += y;
        }
      }
    }
    let last = 2;
    for (let i = 0; i < bins.length; i++) {
      const high = Math.round((20 * 1000 ** ((i + 1) / bins.length) * n) / rate);
      let peak = 0;
      for (let j = last; j < Math.max(last + 1, high); j++) peak = Math.max(peak, real[j] ** 2 + imag[j] ** 2);
      const level = clamp((10 * Math.log10(1e-12 + peak * (4 / n) ** 2) + 80) / 80);
      bins[i] = Math.max(level, bins[i] * 0.87);
      last = high;
    }
    return bins;
  }
}

function line(c, x, y, x1, y1, color = 'white', width = 1) {
  c.strokeStyle = color;
  c.lineWidth = width;
  c.beginPath();
  c.moveTo(x, y);
  c.lineTo(x1, y1);
  c.stroke();
}
function ring(c, r, color = 'white', width = 1, from = 0, to = tau) {
  c.strokeStyle = color;
  c.lineWidth = width;
  c.beginPath();
  c.arc(0, 0, r, from, to);
  c.stroke();
}
function text(c, label, x, y, size = 18, color = 'white') {
  c.font = '740 ' + size + 'px Manrope, sans-serif';
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.fillStyle = color;
  c.fillText(label, x, y);
}

function graticule(c) {
  ring(c, 372, '#fff', 1.6);
  for (let i = 0; i < 240; i++) {
    const a = (i * tau) / 240;
    const r = i % 10 === 0 ? 351 : i % 5 === 0 ? 356 : 362;
    line(c, r * cos(a), r * sin(a), 372 * cos(a), 372 * sin(a), '#ffffffcf', i % 10 === 0 ? 1.8 : 0.95);
  }
  for (const r of [92, 171, 233, 300]) ring(c, r, '#ffffff6b', 1);
  for (let i = 0; i < 4; i++) {
    c.rotate(PI / 2);
    line(c, 0, 0, 0, 308, '#ffffffc9', 1.5);
    line(c, 0, 365, 0, 385, 'white', 2.4);
    line(c, -7, 323, 7, 323, 'white', 2.6);
    line(c, 0, 316, 0, 330, 'white', 2.6);
    c.setLineDash([6, 6]);
    line(c, 0, 0, 221, 221, '#ffffffbf', 1.3);
    c.setLineDash([]);
  }
  text(c, 'L', -235, -238, 24);
  text(c, 'R', 235, -238, 24);
}

export class Meter {
  constructor(canvas) {
    this.canvas = canvas;
    this.fft = new Spectrum();
    this.view = 0;
  }
  input(buffer) {
    this.rate = buffer.sampleRate;
    this.ch = [buffer.getChannelData(0), buffer.getChannelData(1)];
  }
  mode(which) {
    this.view = which;
    this.canvas.setAttribute(
      'aria-label',
      [
        'Stereo vectorscope showing the left and right channels',
        'Frequency spectrum from 20 Hz to 20 kHz',
        'Stereo VU levels, zero VU calibrated to −18 dBFS',
      ][which],
    );
  }
  resize() {
    if (!this.canvas.clientWidth) return;
    if (
      this.surface?.w === this.canvas.clientWidth &&
      this.surface?.h === this.canvas.clientHeight &&
      this.gridDpr === devicePixelRatio &&
      this.fontStatus === document.fonts.status
    )
      return;
    this.gridDpr = devicePixelRatio;
    this.fontStatus = document.fonts.status;
    this.surface = fit(this.canvas);
    const cache = document.createElement('canvas');
    const grid = fit(cache, this.surface.w, this.surface.h);
    grid.ctx.scale(grid.w / 780, grid.h / 780);
    grid.ctx.translate(390, 390);
    graticule(grid.ctx);
    this.grid = cache;
    const n = Math.min(760, Math.max(460, Math.round(cache.width * 0.89)));
    const bitmap = document.createElement('canvas');
    bitmap.width = bitmap.height = n;
    const map = bitmap.getContext('2d');
    const image = map.createImageData(n, n);
    image.data.fill(255);
    this.trace = { image, map, n };
  }
  draw(position, t, still = false) {
    if (!this.surface) return;
    const { ctx: c, w, h } = this.surface;
    c.clearRect(0, 0, w, h);
    c.save();
    c.scale(w / 780, h / 780);
    c.translate(390, 390);
    const end = Math.floor(position * this.rate);
    if (this.view === 0) {
      c.drawImage(this.grid, -390, -390, 780, 780);
      if (this.ch) this.stereo(c, end);
      const a = 0.79 + (still ? 0 : 0.19 * sin(t * 0.48));
      c.translate(297 * cos(a), 297 * sin(a));
      ring(c, 52 + sin(still ? 0 : t * 1.6) * 6, orange, 1.8);
      const light = c.createRadialGradient(-6, -7, 0, 0, 0, 23);
      light.addColorStop(0, '#ffab71');
      light.addColorStop(0.6, '#ff572b');
      light.addColorStop(1, '#c02b06');
      c.fillStyle = light;
      c.beginPath();
      c.arc(0, 0, 18, 0, tau);
      c.fill();
    } else if (this.view === 1) this.spectrum(c, end);
    else this.vu(c, end);
    c.restore();
  }
  stereo(c, end) {
    const [l, r] = this.ch;
    // Accumulate opacity in a bounded persistence buffer, avoiding thousands
    // of individual pixel strokes on large high-DPI displays. Each segment
    // contributes a bilinear footprint. Mono is vertical and side horizontal.
    const { image, map, n } = this.trace;
    const k = n / 2,
      data = image.data;
    for (let i = 3; i < data.length; i += 4) data[i] = 0;

    let prevX, prevY;
    const count = 9600;
    for (let i = 0, index = end - count; i < count; i++, index++) {
      const j = index < 0 ? index + l.length : index;
      const x = k + k * (r[j] - l[j]),
        y = k - k * (l[j] + r[j]);
      if (i > 0) {
        const dx = x - prevX,
          dy = y - prevY;
        const steps = Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)));
        const ink = 12 + (65 * i) / count;
        for (let v = 0; v < steps; v++) {
          const ax = prevX + (v / steps) * dx,
            ay = prevY + (v / steps) * dy;
          const u = ax | 0,
            b = ay | 0;
          if (u < 0 || b < 0 || u >= n - 1 || b >= n - 1) continue;
          const at = (b * n + u) * 4 + 3;
          const hf = ax - u,
            vf = ay - b;
          data[at] += ink * (1 - hf) * (1 - vf);
          data[at + 4] += ink * hf * (1 - vf);
          data[at + n * 4] += ink * (1 - hf) * vf;
          data[at + n * 4 + 4] += ink * hf * vf;
        }
      }
      prevX = x;
      prevY = y;
    }
    // The channels are constant white. Only the alpha plane changes.
    map.putImageData(image, 0, 0);
    c.save();
    c.beginPath();
    c.arc(0, 0, 350, 0, tau);
    c.clip();
    c.drawImage(map.canvas, -348, -348, 696, 696);
    c.restore();
  }
  spectrum(c, end) {
    for (let i = 0; i < 5; i++) {
      const y = -235 + i * 117.5;
      line(c, -302, y, 335, y, '#ffffff69');
      text(c, i ? '−' + i * 20 : '0', -338, y, 21);
    }
    text(c, 'dBFS', -338, -276, 19);
    for (const f of [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000]) {
      const x = mix(-302, 335, Math.log10(f / 20) / 3);
      line(c, x, -235, x, 235, '#ffffff42');
      text(c, f >= 1000 ? f / 1000 + 'k' : String(f), x, 266, 19);
    }
    text(c, 'Hz', 335, 303, 19);
    if (!this.ch) return;
    const bins = this.fft.measure(this.ch[0], this.ch[1], end, this.rate);
    c.beginPath();
    for (let i = 0; i < bins.length; i++) {
      const x = mix(-302, 335, (i + 0.5) / bins.length),
        y = 235 - 470 * bins[i];
      if (i === 0) c.moveTo(x, y);
      else c.lineTo(x, y);
      lineToBar(c, x, y);
    }
    c.strokeStyle = 'white';
    c.lineWidth = 2.7;
    c.stroke();
    function lineToBar(ctx, x, y) {
      ctx.lineTo(x, 235);
      ctx.moveTo(x, y);
    }
  }
  vu(c, end) {
    for (let channel = 0; channel < 2; channel++) {
      c.save();
      c.translate(0, channel ? 436 : 87);
      const start = -2.4,
        stop = -PI + 2.4;
      const angle = (db) => mix(start, stop, clamp((10 ** (db / 20) - 0.1) / (10 ** 0.45 - 0.1)));
      ring(c, 388, '#fff', 3, start, angle(0));
      ring(c, 388, orange, 5, angle(0), stop);
      for (const db of [-20, -10, -6, -3, 0, 2, 4, 6, 8, 9]) {
        const a = angle(db);
        line(c, 364 * cos(a), 364 * sin(a), 389 * cos(a), 389 * sin(a), db > 0 ? orange : 'white', 3);
        text(c, db > 0 ? '+' + db : db, 420 * cos(a), 420 * sin(a), 22, db > 0 ? '#ffb99e' : 'white');
      }
      let total = 0;
      const count = Math.round(this.rate * 0.3);
      if (this.ch) {
        const channelData = this.ch[channel];
        for (let i = end - count; i < end; i += 4)
          total += Math.abs(channelData[i < 0 ? i + channelData.length : i]);
      }
      // Mean rectified voltage, referenced to a full-scale sine attenuated by 18 dB.
      const value = total ? 20 * Math.log10((((total * 4) / count) * PI) / 2) + 18 : -Infinity;
      const a = angle(value);
      line(c, 175 * cos(a), 175 * sin(a), 357 * cos(a), 357 * sin(a), orange, 6);
      text(
        c,
        (channel ? 'R' : 'L') +
          '     ' +
          (value < -90 ? '−∞' : (value > 0 ? '+' : '') + value.toFixed(1)) +
          ' VU',
        0,
        -127,
        28,
      );
      c.restore();
    }
  }
}
