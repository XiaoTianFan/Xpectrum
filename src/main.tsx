import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import playbackScript from '../public/xpectrum-audio-worklet.js?raw';
import { preparePlaybackModule } from './lib/playbackModule';
import { warmConsole } from './lib/console/transport';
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

// M4A and phone videos share the demuxer. Keep these larger modules
// off the critical rendering path. Models and encoders stay on demand.
const warmMedia = () => {
  warmConsole();
  void Promise.allSettled([import('./lib/videoAudio'), import('./lib/aviAudio'), import('./components/VideoPreview')]);
};
if (window.requestIdleCallback) window.requestIdleCallback(warmMedia, { timeout: 1000 });
else requestAnimationFrame(() => setTimeout(warmMedia, 0));
