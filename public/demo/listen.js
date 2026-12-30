import { cues, envelope } from './album.js';

const $ = (selector) => document.querySelector(selector);
const audio = $('#audio');
const studio = $('#studio');
const toggle = $('#toggle');
const trace = $('#trace');
const range = $('#trace input');
const elapsed = $('#elapsed');
const message = $('#message');
const past = $('#past rect');
const duration = envelope.length / 2;
const clock = (s) => Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0');
const lead = (cue) => cue.at - 0.23; // Same lead-in as the editable score.

// Draw the peak/RMS pairs once. At playback speed only the clip and the
// playhead move, with no decoding, resampling or Web Audio context here.
// Collect nearby transients into legible teeth even on a narrow display.
const outline = [];
const reflection = [];
for (let i = 0; i < envelope.length; i += 6) {
  const peak = Math.max(envelope[i], envelope[i + 2] ?? 0, envelope[i + 4] ?? 0);
  const rms = envelope[i + 1];
  outline.push(i + ',' + peak, i + 3 + ',' + rms);
  reflection.push(i + ',' + -peak, i + 3 + ',' + -rms);
}
reflection.reverse();
$('#trace svg').setAttribute('viewBox', '0 -100 ' + envelope.length + ' 200');
$('#mix').setAttribute('d', 'M' + outline.join(' ') + ' ' + reflection.join(' ') + 'Z');
range.max = duration;
$('#duration').textContent = clock(duration);

const movements = cues.map((cue, index) => {
  const item = $('#movement').content.firstElementChild.cloneNode(true);
  const [roman, name] = cue.name.split(' · ');
  const main = item.querySelector('.start');
  const detail = item.querySelector('.detail');
  const variation = item.querySelector('.variation');
  main.querySelector('.roman').textContent = roman;
  main.querySelector('.name').textContent = name;
  main.querySelector('.stamp').textContent = clock(cue.start);
  detail.querySelector('p').textContent = cue.note;
  variation.querySelector('.stamp').textContent = clock(Math.round(cue.at));
  variation.querySelector('.name').textContent = cue.variation;

  function entrance(button, title, position) {
    button.setAttribute('aria-label', 'Play ' + title);
    button.onclick = () => {
      seek(position);
      play();
      if (matchMedia('(max-width:740px)').matches) item.scrollIntoView({ block: 'nearest' });
    };
  }
  entrance(main, name, cue.start);
  entrance(variation, cue.variation, lead(cue));
  $('#movements').append(item);
  return { main, detail, item };
});

let active = -1;
let pending;
let lastLink;
function display(seconds) {
  const position = Math.min(duration, Math.max(0, seconds));
  const stamp = clock(position);
  range.value = Math.floor(position);
  range.setAttribute('aria-valuetext', stamp + ' of ' + clock(duration));
  elapsed.textContent = stamp;
  trace.style.setProperty('--progress', (100 * position) / duration + '%');
  past.setAttribute('width', position * 2);
  let index = 0;
  while (index + 1 < cues.length && cues[index + 1].start <= position) index++;
  if (active !== index) {
    const previous = movements[active];
    if (previous) {
      if (previous.detail.contains(document.activeElement)) previous.main.focus({ preventScroll: true });
      previous.detail.hidden = true;
      previous.main.removeAttribute('aria-current');
    }
    active = index;
    movements[index].detail.hidden = false;
    movements[index].main.setAttribute('aria-current', 'true');
    if (audio.src) identify();
  }
  const isVariation = position >= lead(cues[index]);
  const link = index + 1 + (isVariation ? '/variation' : '');
  if (link !== lastLink) {
    lastLink = link;
    studio.href = '/studio/#demo' + (link === '1' ? '' : '/' + link);
    studio.title = 'Open ' + (isVariation ? cues[index].variation : cues[index].name) + ' in Studio';
    if (link !== '1' || location.hash) history.replaceState(null, '', '#' + link);
  }
}

// Safari may discard currentTime before metadata exists. Do not request
// media on a shared link, and keep play() inside the first tap gesture.
function seek(position) {
  if (audio.readyState) {
    audio.currentTime = position;
    pending = undefined;
  } else {
    pending = position;
  }
  display(position);
}
function sync() {
  display(pending ?? audio.currentTime);
  const playing = !audio.paused && !audio.ended;
  toggle.classList.toggle('playing', playing);
  toggle.setAttribute('aria-label', playing ? 'Pause' : 'Play');
}
// Keep the movement name on the lock screen during a long listen.
function identify() {
  if (!navigator.mediaSession || !window.MediaMetadata) return;
  navigator.mediaSession.metadata = new MediaMetadata({
    title: cues[active].name,
    album: $('h1 img').alt,
    artist: 'Xpectrum',
    artwork: [{ src: $('h1 img').src, sizes: '1440x1440', type: 'image/jpeg' }],
  });
}
function failed() {
  if (pending == null) pending = audio.currentTime;
  message.textContent = 'Audio unavailable. Press Play to retry or use the MP3 link above.';
  sync();
}
function play() {
  message.textContent = '';
  if (!audio.src) {
    audio.src = $('a[download]').href;
    identify();
  } else if (audio.error) audio.load();
  else if (audio.ended) seek(0);
  audio.play().catch((err) => {
    if (err.name !== 'AbortError') failed();
  });
}
function followLink() {
  const match = /^#([1-8])(\/variation)?$/.exec(location.hash);
  const cue = cues[Number(match?.[1] ?? 1) - 1];
  seek(match?.[2] ? lead(cue) : cue.start);
  if (match && active > 0 && matchMedia('(max-width:740px)').matches) {
    movements[active].item.scrollIntoView({ block: 'nearest' });
  }
}

audio.onloadedmetadata = () => {
  if (pending != null) seek(pending);
};
audio.onwaiting = () => toggle.setAttribute('aria-busy', 'true');
audio.onplaying = () => toggle.removeAttribute('aria-busy');
audio.onplay = audio.onpause = audio.onended = audio.ontimeupdate = sync;
audio.onerror = failed;
toggle.onclick = () => (audio.paused || audio.ended ? play() : audio.pause());
range.oninput = () => seek(range.valueAsNumber);
studio.onclick = () => audio.pause();
window.addEventListener('hashchange', followLink);
document.addEventListener('keydown', (event) => {
  if (event.code !== 'Space' || event.altKey || event.metaKey || event.ctrlKey || event.target.closest('button,a'))
    return;
  event.preventDefault();
  if (!event.repeat) toggle.click();
});
$('#transport').hidden = false;
followLink();
