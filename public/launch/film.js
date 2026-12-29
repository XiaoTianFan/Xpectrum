import { notice, silence } from './sound.js';

export function cinema(section) {
  const player = section.querySelector('video');
  const cover = section.querySelector('.cover');
  const image = cover.querySelector('img');
  const manifest = navigator.connection?.saveData ? '/launch/film-v1/360/index.m3u8' : '/launch/film-v1/film.m3u8';
  const native = player.canPlayType('application/vnd.apple.mpegurl') &&
    (!window.MediaSource || 'webkitShowPlaybackTargetPicker' in player);
  let mode = 'idle';
  let stream;
  let playing = false;
  let timer;
  let lastTime = 0;

  function poster() {
    if (!image.hasAttribute('src')) image.src = image.dataset.poster;
  }

  function run() {
    if (!playing) return;
    const source = mode;
    player.play().catch((error) => {
      if (source !== mode || error.name === 'AbortError') return;
      if (error.name === 'NotAllowedError') {
        pause();
        notice('Press Play in the video to start the film.');
      } else recover();
    });
  }

  function progressive() {
    mode = 'mp4';
    clearTimeout(timer);
    stream?.destroy();
    stream = undefined;
    player.src = cover.href;
    if (lastTime > 0) player.currentTime = lastTime;
    run();
  }

  function recover() {
    if (mode === 'idle') return;
    if (mode !== 'mp4') return progressive();
    // Give a failed network request a real retry path, including on iOS
    // where a media error can leave the native controls disabled.
    pause();
    mode = 'idle';
    player.removeAttribute('src');
    player.load();
    player.hidden = true;
    cover.hidden = false;
    notice('Couldn’t load the film. Check your connection and tap Play to retry.');
  }

  // Some browsers announce HLS support but never deliver a decoded frame.
  function watchProgress() {
    clearTimeout(timer);
    if (playing && mode === 'hls') timer = setTimeout(progressive, 10000);
  }

  async function adaptive() {
    try {
      const { default: Hls } = await import('/launch/hls.light.min.mjs');
      if (mode !== 'hls') return;
      if (!Hls.isSupported()) return progressive();
      stream = new Hls({
        startLevel: 0,
        capLevelToPlayerSize: true,
        abrEwmaDefaultEstimate: 600000,
        maxBufferLength: 10,
        maxMaxBufferLength: 16,
        backBufferLength: 6,
      });
      stream.on(Hls.Events.ERROR, (_, data) => {
        if (data.fatal && mode === 'hls') progressive();
      });
      stream.attachMedia(player);
      stream.loadSource(manifest);
      run();
    } catch {
      if (mode === 'hls') progressive();
    }
  }

  function play() {
    silence();
    playing = true;
    poster();
    player.poster = image.src;
    cover.hidden = true;
    player.hidden = false;
    player.focus({ preventScroll: true });
    if (mode !== 'idle') {
      if (player.hasAttribute('src')) run();
      return;
    }
    mode = 'hls';
    watchProgress();
    // Set the source and call play synchronously in the tap for Safari.
    // The first variant is 360p. Only the player can opt up after measuring.
    if (native) {
      player.src = manifest;
      run();
    } else if (window.MediaSource) {
      adaptive();
    } else progressive();
  }

  function pause() {
    playing = false;
    clearTimeout(timer);
    player.pause();
  }
  cover.addEventListener('click', (event) => {
    if (event.metaKey || event.altKey || event.ctrlKey || event.shiftKey) return;
    event.preventDefault();
    play();
  });
  player.addEventListener('error', recover);
  player.addEventListener('play', () => {
    silence();
    playing = true;
    watchProgress();
  });
  player.addEventListener('pause', () => {
    if (!player.error) {
      playing = false;
      clearTimeout(timer);
    }
  });
  player.addEventListener('timeupdate', () => {
    if (!player.error && player.currentTime !== lastTime) {
      lastTime = player.currentTime;
      watchProgress();
    }
  });
  player.addEventListener('seeked', watchProgress);
  return { poster, play, pause };
}
