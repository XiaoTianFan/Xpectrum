import { notice, silence } from './sound.js';

export function cinema(section) {
  const player = section.querySelector('video');
  const cover = section.querySelector('.cover');
  const image = cover.querySelector('img');
  const direct = section.querySelector('.direct-film');
  const status = section.querySelector('.film-status');
  let request;
  let localURL;
  let timer;
  let lastTime = 0;
  let requested = false;

  // Choose once. A missing speed estimate (including Safari) gets the
  // lightweight 30 fps file. Never interrupt playback to change resolution.
  function source() {
    const net = navigator.connection;
    if (net?.saveData || net?.downlink < 0.85 || ['slow-2g', '2g'].includes(net?.effectiveType)) return direct.href;
    if (net?.downlink >= 6 && matchMedia('(pointer:fine) and (min-width:1024px)').matches)
      return '/launch/film-v1/film.mp4'; // 540p fast-start MP4
    return cover.href;
  }

  function poster() {
    if (!image.hasAttribute('src')) image.src = image.dataset.poster;
  }

  function pause() {
    requested = false;
    clearTimeout(timer);
    status.value = '';
    player.pause();
    if (request) {
      request.abort();
      request = undefined;
      cover.hidden = false;
      player.hidden = true;
    }
  }

  function retry(showError = true) {
    pause();
    if (localURL) URL.revokeObjectURL(localURL);
    localURL = undefined;
    player.removeAttribute('src');
    player.load();
    player.hidden = true;
    cover.hidden = false;
    if (showError) {
      direct.hidden = false;
      notice('Tap Play to retry or open the film directly.');
    }
  }

  // A CDN or proxy can serve ordinary GETs but reject the media stack's
  // byte-range probes. Read the entire small alternate file in one GET.
  // The same video element keeps its controls, captions and play permission.
  function recover() {
    if (request || !player.hasAttribute('src')) return;
    // A late error after navigating away must not restart playback.
    if (!requested) return retry(false);
    if (localURL) return retry();
    clearTimeout(timer);
    const xhr = new XMLHttpRequest();
    request = xhr;
    player.removeAttribute('src');
    player.load();
    status.value = 'Buffering film…';
    xhr.open('GET', direct.href + '?whole=1');
    xhr.responseType = 'blob';
    xhr.timeout = 120000;
    xhr.onprogress = (event) => {
      if (event.lengthComputable && event.total)
        status.value = 'Buffering film · ' + Math.floor(100 * event.loaded / event.total) + '%';
    };
    xhr.onerror = xhr.ontimeout = () => retry();
    xhr.onload = () => {
      request = undefined;
      if (xhr.status !== 200 || !xhr.response?.size) return retry();
      localURL = URL.createObjectURL(xhr.response.slice(0, xhr.response.size, 'video/mp4'));
      play();
    };
    xhr.send();
  }

  // Handle a stalled startup as well as explicit media errors. Never
  // replace a paused film or let a late timeout restart it off screen.
  function watch() {
    clearTimeout(timer);
    if (requested && !player.paused && !player.ended && !request) timer = setTimeout(recover, 6500);
  }

  function play() {
    if (request) return;
    silence();
    requested = true;
    poster();
    player.poster = image.src;
    cover.hidden = true;
    direct.hidden = true;
    player.hidden = false;
    if (!player.hasAttribute('src')) {
      status.value = 'Loading film…';
      player.src = localURL || source();
      player.load();
    }
    // Safari requires the initial play() in the original tap, without an
    // intervening import, fetch or metadata callback.
    const url = player.src;
    player.play().catch((error) => {
      if (url !== player.src || error.name === 'AbortError') return;
      if (error.name === 'NotAllowedError') {
        pause();
        player.hidden = true;
        cover.hidden = false;
        notice('Film ready. Tap Play to start.');
      } else recover();
    });
    watch();
    player.focus({ preventScroll: true });
  }

  cover.addEventListener('click', (event) => {
    if (event.metaKey || event.altKey || event.ctrlKey || event.shiftKey) return;
    event.preventDefault();
    play();
  });
  player.addEventListener('error', () => {
    if (player.error) recover();
  });
  player.addEventListener('play', () => {
    if (player.paused) return;
    requested = true;
    silence();
    watch();
  });
  player.addEventListener('loadedmetadata', () => {
    if (lastTime > 0 && lastTime < player.duration) player.currentTime = lastTime;
  });
  player.addEventListener('playing', () => {
    status.value = '';
    watch();
  });
  player.addEventListener('pause', () => {
    if (player.paused && !request && !player.error) {
      requested = false;
      clearTimeout(timer);
      status.value = '';
    }
  });
  player.addEventListener('timeupdate', () => {
    if (!player.error && player.readyState && player.currentTime !== lastTime) {
      lastTime = player.currentTime;
      watch();
    }
  });
  player.addEventListener('seeked', watch);
  return { poster, play, pause };
}
