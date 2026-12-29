import { fit, clamp } from './thread.js';
import { Loop, linear } from './sound.js';
import { Meter } from './meter.js';

function toggle(section, onChange) {
  const buttons = [...section.querySelectorAll('.switch button')];
  const set = (value) => {
    buttons.forEach((button, i) => button.setAttribute('aria-pressed', String(i === value)));
    onChange(value);
  };
  buttons.forEach((button, i) => button.addEventListener('click', () => set(i)));
  return set;
}

// Compute true min/max envelopes at device resolution. Cache the raster
// between resizes: playheads, dissolves and gain gestures are cheap layers.
function envelope(canvas, audio, channels, color, gain = 1) {
  if (!audio || !canvas.clientWidth || !canvas.clientHeight) return;
  const { ctx, w, h } = fit(canvas);
  const stripe = h / channels;
  const count = canvas.width;
  const step = audio.length / count;
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = color;
  ctx.beginPath();
  for (let ch = 0; ch < channels; ch++) {
    const samples = audio.getChannelData(ch);
    const zero = stripe * (ch + 0.5);
    const scale = stripe * 0.49 * gain;
    let start = 0;
    for (let i = 0; i < count; i++) {
      const end = Math.min(samples.length, Math.round(step * (i + 1)));
      let low = 0,
        high = 0;
      for (; start < end; start++) {
        const x = samples[start];
        if (x < low) low = x;
        if (x > high) high = x;
      }
      const top = Math.min(stripe / 2, high * scale);
      const bottom = Math.min(stripe / 2, -low * scale);
      ctx.rect((i * w) / count, zero - top, w / count + 0.12, Math.max(0.42, top + bottom));
    }
  }
  ctx.fill();
}

function editor(section, changed) {
  const wave = section.querySelector('.wave');
  const spectrum = section.querySelector('.spectrogram');
  const blend = section.querySelector('.blend input');
  const [onlyFrequency, onlyWave] = section.querySelectorAll('.blend button');
  let cleaned = false;
  const paint = () => envelope(wave, loop.buffers?.[+cleaned], 1, '#da4120', 2.32);
  const loop = new Loop({
    section,
    name: 'the chime',
    seconds: 2.5,
    files: ['chime', 'clean'],
    gains: () => (cleaned ? [0, 1] : [1, 0]),
    loaded: paint,
    changed,
  });
  toggle(section, (index) => {
    cleaned = index === 1;
    spectrum.classList.toggle('cleaned', cleaned);
    loop.level();
    paint();
  });
  const mix = () => {
    const value = blend.valueAsNumber;
    blend.style.setProperty('--fill', value + '%');
    const f = clamp(2 - value / 50),
      a = clamp(value / 50);
    spectrum.style.opacity = f;
    section.querySelector('.frequency').style.setProperty('--spectral', f);
    wave.style.opacity = a;
    blend.setAttribute(
      'aria-valuetext',
      Math.round(100 * f) + '% spectrogram, ' + Math.round(a * 100) + '% waveform',
    );
  };
  blend.addEventListener('input', mix);
  onlyFrequency.onclick = () => {
    blend.value = 0;
    mix();
  };
  onlyWave.onclick = () => {
    blend.value = 100;
    mix();
  };
  mix();
  // Same transform as the multiresolution STFT, from 3.2 kHz to 36 Hz.
  const y = (hz) => (Math.log(3235 / (hz + 35)) / Math.log(3235 / 71)) * 100 + '%';
  section.querySelector('.frequency').style.setProperty('--hum', y(120));
  for (const frequency of [2000, 1000, 500, 250, 120, 60]) {
    const label = document.createElement('span');
    label.style.top = y(frequency);
    if (frequency === 120) label.classList.add('hum');
    label.textContent = frequency >= 1000 ? frequency / 1000 + ' kHz' : frequency + ' Hz';
    section.querySelector('.hz').append(label);
  }
  return { loop, paint };
}

const stems = [
  ['Drums', '#003bb8', 1.74],
  ['Bass', '#ee431b', 2.7],
  ['Lead', '#8036cf', 2.15],
  ['Other', '#007370', 2.15],
];

function consoleDemo(section, changed) {
  const tracks = section.querySelector('.tracks');
  const levels = stems.map(() => 0),
    solo = new Set();
  const beats = section.querySelector('.beats');
  for (let i = 0; i <= 8; i++) {
    const tick = document.createElement('span');
    tick.textContent = i * 2 + 1;
    beats.append(tick);
  }
  const lanes = stems.map(([label], i) => {
    const row = document.createElement('div');
    row.className = 'track';
    row.innerHTML =
      '<div class="channel"><b>' +
      label +
      '</b>' +
      '<button aria-label="Solo ' +
      label +
      '" title="Solo ' +
      label +
      '" aria-pressed="false" class="solo">S</button>' +
      '<div class="level"><output></output><input type="range" min="-42" max="6" step=".5" value="0" aria-label="' +
      label +
      ' gain"></div></div>' +
      '<canvas aria-hidden="true"></canvas>';
    tracks.append(row);
    const canvas = row.querySelector('canvas'),
      slider = row.querySelector('input');
    const button = row.querySelector('button'),
      output = row.querySelector('output');
    button.addEventListener('click', () => {
      if (solo.has(i)) solo.delete(i);
      else solo.add(i);
      adjust();
    });
    slider.addEventListener('input', () => {
      levels[i] = slider.valueAsNumber;
      adjust();
    });
    slider.addEventListener('dblclick', () => {
      levels[i] = 0;
      adjust();
    });
    return { canvas, slider, button, output, row };
  });
  const paint = () =>
    lanes.forEach(({ canvas }, i) => envelope(canvas, loop.buffers?.[i], 2, stems[i][1], stems[i][2]));
  const enabled = (i) => !solo.size || solo.has(i);
  const loop = new Loop({
    section,
    name: 'the stem mix',
    seconds: 8,
    files: stems.map(([label]) => label.toLowerCase()),
    // Leave 6 dB above unity so even all four faders up cannot clip this loop.
    gains: () => levels.map((db, i) => (!enabled(i) || db <= -42 ? 0 : linear(db - 6))),
    loaded: paint,
    changed,
  });
  function adjust() {
    lanes.forEach(({ slider, button, output, row, canvas }, i) => {
      const db = levels[i];
      row.classList.toggle('muted', !enabled(i) || db <= -42);
      button.setAttribute('aria-pressed', String(solo.has(i)));
      slider.value = db;
      slider.style.setProperty('--fill', ((db + 42) / 48) * 100 + '%');
      const value = db <= -42 ? '−∞' : (db > 0 ? '+' : '') + db.toFixed(1);
      output.value = value + ' dB';
      slider.setAttribute('aria-valuetext', db <= -42 ? 'Muted' : output.value);
      canvas.style.opacity = !enabled(i) || db <= -42 ? 0.14 : clamp(0.4 + 0.6 * linear(db / 2));
    });
    loop.level();
  }
  section.querySelector('.reset').onclick = () => {
    solo.clear();
    levels.fill(0);
    adjust();
  };
  adjust();
  return { loop, paint };
}

function meters(section, changed) {
  const meter = new Meter(section.querySelector('canvas'));
  function paint() {
    meter.resize();
    changed();
  }
  const loop = new Loop({
    section,
    name: 'the meter example',
    seconds: 10.1,
    files: ['lift'],
    gains: () => [1],
    loaded: ([audio]) => {
      meter.input(audio);
      changed();
    },
    changed,
  });
  toggle(section, (i) => {
    meter.mode(i);
    changed();
  });
  return { loop, paint, meter };
}

function agents(section, changed, send) {
  const target = section.querySelector('#target');
  const result = section.querySelector('output');
  const strips = section.querySelectorAll('.take');
  const review = section.querySelector('.review');
  const before = -13.3009274;
  let preview = true;
  const readTarget = () => {
    const lufs = Number(target.value);
    result.value = '−' + Math.abs(lufs).toFixed(1) + ' LUFS';
    return linear(lufs - before);
  };
  let amount = readTarget();
  const paint = () => {
    strips.forEach((strip, i) => {
      strip.classList.toggle('active', i === +preview);
      envelope(strip.querySelector('canvas'), loop.buffers?.[0], 1, '#0035b1', 1.5 * (i ? amount : 1));
    });
  };
  const loop = new Loop({
    section,
    name: 'the agent comparison',
    seconds: 10.1,
    files: ['lift'],
    gains: () => [preview ? amount : 1],
    loaded: paint,
    changed,
  });
  const choose = toggle(section, (i) => {
    preview = !!i;
    loop.level();
    paint();
  });
  function apply(event) {
    event?.preventDefault();
    amount = readTarget();
    choose(1);
    send();
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
      review.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.019)' }, { transform: 'scale(1)' }], {
        duration: 450,
        delay: 260,
        easing: 'cubic-bezier(.22,.68,.3,1)',
      });
    }
    if (event?.type === 'submit' && !loop.playing) loop.play();
  }
  target.addEventListener('change', apply);
  section.querySelector('form').addEventListener('submit', apply);
  return { loop, paint };
}

export function demos(chapters, changed, send) {
  return [
    null,
    editor(chapters[1], changed),
    consoleDemo(chapters[2], changed),
    meters(chapters[3], changed),
    agents(chapters[4], changed, send),
  ];
}
