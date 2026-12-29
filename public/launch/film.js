import { notice, silence } from './sound.js';

export function cinema(section) {
  const screen = section.querySelector('.screen');
  const player = section.querySelector('video');
  const cover = section.querySelector('.cover');
  const image = cover.querySelector('img');
  const controls = section.querySelector('.film-controls');
  const [chapter, quality] = controls.querySelectorAll('select');
  const constrained = () =>
    navigator.connection?.saveData || ['slow-2g', '2g', '3g'].includes(navigator.connection?.effectiveType);

  function poster() {
    if (!image.hasAttribute('src')) image.src = image.dataset.poster;
  }
  function run() {
    player.play().catch((error) => {
      if (error.name !== 'AbortError') notice('Press Play in the player or use Download 1440p.');
    });
  }
  function play() {
    silence();
    if (!player.hasAttribute('src')) {
      // Smaller decoders and constrained links can use 30 fps. Keep the
      // complete 60 fps stream selectable without fetching either on scroll.
      quality.selectedIndex = screen.clientWidth >= 940 && !constrained() ? 1 : 0;
      player.src = quality.value;
    }
    cover.hidden = true;
    player.hidden = false;
    controls.hidden = false;
    player.focus({ preventScroll: true });
    run();
  }
  cover.addEventListener('click', (event) => {
    if (event.metaKey || event.altKey || event.ctrlKey || event.shiftKey) return;
    event.preventDefault();
    play();
  });
  player.addEventListener('play', silence);
  chapter.addEventListener('change', () => {
    player.currentTime = Number(chapter.value);
    chapter.value = '';
    run();
  });
  function loadAt(at, keepPlaying) {
    player.onloadedmetadata = () => {
      player.onloadedmetadata = null;
      if (at) player.currentTime = at;
    };
    player.load();
    if (keepPlaying) run();
  }
  quality.addEventListener('change', () => {
    const at = player.ended ? 0 : player.currentTime;
    const keepPlaying = !player.paused;
    player.preload = 'auto';
    player.src = quality.value;
    loadAt(at, keepPlaying);
  });
  // Some WebKit decoders report both seeked and playing but never advance
  // past the target frame. Re-open that range once, only for active playback.
  let check;
  let recovered = -1;
  const cancelCheck = () => clearTimeout(check);
  for (const event of ['pause', 'seeking', 'emptied']) player.addEventListener(event, cancelCheck);
  player.addEventListener('seeked', () => {
    cancelCheck();
    if (player.paused) return;
    const at = player.currentTime;
    if (Math.abs(recovered - at) < 0.1) return;
    check = setTimeout(() => {
      if (document.hidden || player.paused || player.seeking || player.ended || player.error) return;
      if (player.readyState < player.HAVE_CURRENT_DATA || Math.abs(player.currentTime - at) > 0.05) return;
      recovered = at;
      loadAt(at, true);
    }, 3600);
  });
  return { poster, play, pause: () => player.pause() };
}
