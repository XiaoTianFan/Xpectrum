import { clamp } from './thread.js';
import { Motion, phase } from './motion.js';
import { demos } from './demos.js';
import { silence } from './sound.js';
import { cinema } from './film.js';

const $ = (selector) => document.querySelector(selector);
const root = document.documentElement;
const chapters = [...document.querySelectorAll('.chapter')];
const names = ['Introduction', 'Editor', 'Console', 'Meters', 'Agents', 'Film'];
const last = chapters.length - 1;
const header = $('.mast'),
  menu = $('.menu'),
  next = $('.advance');
const nav = [...document.querySelectorAll('#chapters a')];
const ruler = $('.ruler'),
  scrubber = ruler.querySelector('input');
const movie = cinema($('#film'), resize);
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const motion = new Motion(chapters);

let position = 0,
  current = -1,
  step = 1,
  stops = [];
let frame = 0,
  layoutPending = true,
  dirty = true,
  lastTime = 0,
  meterTime = 0,
  impulse = 0;
let lastMotionPreference = reduced.matches,
  tapeTime = 0;
let px = 0,
  py = 0,
  mx = 0,
  my = 0,
  stillMeter = false;
const requested = new Set();
const parts = demos(chapters, request, () => {
  impulse = performance.now();
  request();
});

function request() {
  dirty = true;
  if (!frame && !document.hidden) frame = requestAnimationFrame(render);
}
function layout() {
  // Fixed stages need room for every control. In landscape splitscreen, text
  // zoom and small windows, flow normally instead of cropping the bottom.
  const canPin = !reduced.matches && innerWidth >= 320 && innerHeight >= 340;
  lastMotionPreference = reduced.matches;
  const previousY = scrollY,
    previousStep = step,
    pinned = motion.enabled;
  root.classList.add('measuring');
  movie.layout();
  root.classList.toggle('moving', canPin);
  if (
    canPin &&
    chapters.some((el) => {
      const stage = el.querySelector('.stage');
      return stage.scrollHeight > stage.clientHeight + 2 || stage.scrollWidth > stage.clientWidth + 2;
    })
  )
    root.classList.remove('moving');
  motion.layout(root.classList.contains('moving'), parts);
  root.classList.remove('measuring');
  stops = chapters.map((el) => el.offsetTop);
  step = stops[1] - stops[0];
  // A portrait scroll offset can be several chapters away in landscape.
  // Keep the same fractional playhead on the newly measured time scale.
  if (current >= 0 && (pinned !== motion.enabled || Math.abs(previousStep - step) > 1)) {
    const top = motion.enabled && pinned ? position * step : stops[current];
    window.scrollTo({ top, behavior: 'instant' });
  } else if (!motion.enabled && scrollY < previousY - 1) {
    // Probing the shorter pinned layout can clamp the scroll offset of a
    // deep link near the bottom of a taller, naturally scrolling document.
    window.scrollTo({ top: previousY, behavior: 'instant' });
  }
  parts.forEach((d) => d?.paint());
  layoutPending = false;
}

function preload(index) {
  if (requested.has(index)) return;
  requested.add(index);
  if (index === 1) {
    for (const img of chapters[1].querySelectorAll('[data-spectrum]')) {
      if (!img.hasAttribute('src')) img.src = img.dataset.spectrum;
    }
  }
  if (index === last) {
    movie.poster();
  } else if (parts[index]) {
    // Fail quietly on speculative fetch. A playback attempt can retry.
    parts[index].loop.load().catch(() => {});
  }
}

function activate(index) {
  if (current === index) return;
  parts[current]?.loop.pause();
  if (index !== last) movie.pause();
  if (current >= 0 && chapters[current].contains(document.activeElement)) {
    document.activeElement.blur();
  }
  current = index;
  preload(index);
  header.classList.remove('open');
  menu.setAttribute('aria-expanded', 'false');
  nav.forEach((a) => {
    if (a.hash === '#' + chapters[index].id) a.setAttribute('aria-current', 'location');
    else a.removeAttribute('aria-current');
  });
  next.href = '#' + chapters[(index + 1) % chapters.length].id;
  next.querySelector('span').textContent = index === last ? 'Back to top' : 'Scroll to explore';
  next.setAttribute('aria-label', index === last ? 'Back to top' : 'Continue to ' + names[index + 1]);
  $('.index b').textContent = String(index + 1).padStart(2, '0');
  scrubber.setAttribute('aria-valuetext', names[index]);
}

function update() {
  if (motion.enabled) position = Math.min(last, Math.max(0, scrollY / step));
  else {
    const middle = scrollY + innerHeight / 2;
    const i = Math.max(
      0,
      stops.findLastIndex((y) => y <= middle),
    );
    const distance = (stops[i + 1] || document.body.offsetHeight) - stops[i];
    position = Math.min(last, Math.max(0, i + clamp((middle - stops[i]) / distance) - 0.5));
    if (scrollY + innerHeight >= root.scrollHeight - 2) position = last;
  }
  const active = Math.round(position);
  if (active !== current) activate(active);
  if (!navigator.connection?.saveData && position > 0.025 && position > active + 0.02) preload(active + 1);
  if (position > 0 && position < 1 && !navigator.connection?.saveData) preload(1);
  const p = motion.enabled ? phase(position) : current;
  const dark = p >= 2.51 && p < 3.49;
  if (root.classList.contains('in-blue') !== dark) {
    root.classList.toggle('in-blue', dark);
    $('meta[name="theme-color"]').content = dark ? '#002fa7' : '#f8f7f3';
  }
  ruler.style.setProperty('--progress', (position / last) * 100 + '%');
  scrubber.value = position * 100;
  return p;
}

function render(now) {
  frame = 0;
  // Some WebViews expose a new media-query value before sending "change".
  if (lastMotionPreference !== reduced.matches) layoutPending = true;
  const needsPaint = dirty || layoutPending;
  dirty = false;
  if (layoutPending) layout();
  const p = needsPaint ? update() : motion.enabled ? phase(position) : current;
  const t = reduced.matches ? 0 : now / 1000;
  const f = 1 - Math.exp(-Math.max(1, now - lastTime) / 125);
  px += (mx - px) * f;
  py += (my - py) * f;
  const loop = parts[current]?.loop;
  loop?.tick();
  const signal = impulse ? clamp((now - impulse) / 650) : 0;
  if (signal === 1) impulse = 0;
  const dynamics = motion.enabled && (p < 1 || (p > 1 && p < 2.91) || (p > 3.08 && p < 4.89));
  // Follow user gestures at display rate. A quiet sculpture or a resting
  // ribbon only needs film cadence, especially on 120 Hz phones.
  const interacting = !!impulse || Math.abs(px - mx) + Math.abs(py - my) > 0.006;
  if (needsPaint || (dynamics && (interacting || now - tapeTime >= 32))) {
    motion.draw(p, t, px, py, signal, parts);
    tapeTime = now;
  }

  const metersVisible = motion.enabled ? p > 2.22 && p < 3.55 : current === 3;
  const meterLoop = parts[3].loop;
  const live = meterLoop.playing;
  const drift = !reduced.matches && !stillMeter;
  if (metersVisible && (needsPaint || now - meterTime > 1000 / 32)) {
    const pos = live || stillMeter ? meterLoop.position : 1.26 + ((t * 0.66) % 7.5);
    parts[3].meter.draw(pos, t, !live && !drift);
    meterTime = now;
  }
  lastTime = now;
  if (!frame && (loop?.playing || dynamics || (metersVisible && drift))) frame = requestAnimationFrame(render);
}

function resize() {
  layoutPending = true;
  request();
}
function showMenu(open) {
  header.classList.toggle('open', open);
  menu.setAttribute('aria-expanded', String(open));
}
menu.addEventListener('click', (e) => {
  const open = !header.classList.contains('open');
  showMenu(open);
  if (open && e.detail === 0) nav[0].focus({ preventScroll: true });
});
document.addEventListener('pointerdown', (e) => {
  if (!header.contains(e.target)) showMenu(false);
});
header.addEventListener('focusout', (e) => {
  if (!header.contains(e.relatedTarget)) showMenu(false);
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && header.classList.contains('open')) {
    showMenu(false);
    menu.focus();
  }
});
function go(index, instant = false) {
  const top = stops[index];
  const adjacent = Math.abs(index - position) < 1.6;
  window.scrollTo({ top, behavior: !instant && !reduced.matches && adjacent ? 'smooth' : 'instant' });
  request();
}

document.addEventListener('click', (e) => {
  if (e.defaultPrevented || e.metaKey || e.altKey || e.ctrlKey || e.shiftKey) return;
  const link = e.target.closest('a[href^="#"]');
  if (!link) return;
  const index = chapters.findIndex((x) => x.id === link.hash.slice(1));
  if (index < 0) return;
  e.preventDefault();
  showMenu(false);
  if (location.hash !== link.hash) history.pushState(null, '', link.hash);
  const watch = link.classList.contains('watch');
  go(index, watch);
  if (watch) movie.play();
});

function scrub(value) {
  const i = Math.floor(value);
  const top = stops[i] + (value - i) * ((stops[i + 1] ?? stops[i]) - stops[i]);
  scrollTo({ top, behavior: 'instant' });
}
// The actual range stays focusable for keyboard and assistive technology.
// Capture direct manipulation on its ruler. Some WebKit versions drop the
// range's change event as soon as the document scrolls beneath the finger.
let drag;
function atPointer(e) {
  return last * clamp((e.clientX - drag.left) / drag.width);
}
ruler.addEventListener('pointerdown', (e) => {
  if (drag || e.button !== 0 || !e.isPrimary) return;
  e.preventDefault();
  const { left, width } = ruler.getBoundingClientRect();
  drag = { id: e.pointerId, left, width, origin: e.clientX };
  ruler.setPointerCapture(e.pointerId);
});
ruler.addEventListener('pointermove', (e) => {
  if (drag?.id === e.pointerId && Math.abs(e.clientX - drag.origin) > 2) scrub(atPointer(e));
});
ruler.addEventListener('pointerup', (e) => {
  if (drag?.id !== e.pointerId) return;
  const index = Math.round(atPointer(e));
  drag = undefined;
  go(index);
});
ruler.addEventListener('lostpointercapture', (e) => {
  if (drag?.id === e.pointerId) drag = undefined;
});
scrubber.addEventListener('input', () => scrub(scrubber.valueAsNumber / 100));
scrubber.addEventListener('change', () => go(Math.round(scrubber.valueAsNumber / 100)));
scrubber.addEventListener('keydown', (e) => {
  let i;
  if (e.key === 'ArrowLeft' || e.key === 'ArrowDown' || e.key === 'PageDown') i = Math.round(position) - 1;
  if (e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'PageUp') i = Math.round(position) + 1;
  if (e.key === 'Home') i = 0;
  if (e.key === 'End') i = last;
  if (i === undefined) return;
  e.preventDefault();
  go(Math.max(0, Math.min(i, last)), true);
});
parts[3].loop.button.addEventListener('click', () => {
  stillMeter = true;
});
window.addEventListener('resize', resize);
window.addEventListener('scroll', request, { passive: true });
document.addEventListener(
  'pointermove',
  (e) => {
    if (reduced.matches || current !== 0) return;
    mx = (e.clientX / innerWidth) * 2 - 1;
    my = (e.clientY / innerHeight) * 2 - 1;
  },
  { passive: true },
);
function pause() {
  silence();
  movie.pause();
  if (frame) cancelAnimationFrame(frame);
  frame = 0;
}
window.addEventListener('pagehide', pause);
window.addEventListener('pageshow', resize);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) pause();
  else request();
});
reduced.addEventListener('change', () => {
  const index = current;
  layout();
  go(Math.max(0, index), true);
});
layout();
request();
document.fonts.ready.then(resize);
