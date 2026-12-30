import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import playbackScript from '../public/xpectrum-audio-worklet.js?raw';
import { preparePlaybackModule } from './lib/playbackModule';
import peakModule from './lib/dsp/waveform.wasm?url';
import { preparePeaks } from './lib/analysis/waveform';
import { warmConsole } from './lib/console/transport';
import { openDemo } from './lib/console/actions';
import { demoEntrance } from './lib/console/demoScore';
import { warmUpDsp } from './lib/audioEngine';
import './index.css';
import './agent/boot';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// Run once, outside React's effects. No audio device or input is opened.
preparePlaybackModule(playbackScript);
warmUpDsp();

// Vite inlines this tiny module. Drawing can start before it resolves.
// Browsers without SIMD keep using the same exact JavaScript peak index.
void fetch(peakModule).then((r) => r.arrayBuffer()).then(preparePeaks).catch(() => {});

// A direct link opens the score on a fresh Studio visit. Changing the
// fragment on a working tab never loads media or interrupts playback.
if (location.pathname === '/studio/') {
  const entry = demoEntrance(location.hash);
  if (entry) void openDemo(entry);
}

// M4A and phone videos share the demuxer. Keep these larger modules
// off the critical rendering path. Models and encoders stay on demand.
const warmMedia = () => {
  warmConsole();
  void Promise.allSettled([import('./lib/videoAudio'), import('./lib/aviAudio'), import('./components/VideoPreview')]);
};
if (window.requestIdleCallback) window.requestIdleCallback(warmMedia, { timeout: 1000 });
else requestAnimationFrame(() => setTimeout(warmMedia, 0));
