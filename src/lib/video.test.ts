import { test } from 'node:test';
import assert from 'node:assert/strict';
import { useAppStore, type AudioHistoryState } from '../store';
import { PcmAudio } from './dsp/pcm';
import { mediaTime, followNativeVideo, loopsToVideoEnd } from './videoSync';
import { initialPlacement, placeVideo, videoRect } from './videoLayout';

const pcm = PcmAudio.fromChannels([new Float32Array(80000)], 8000);
const file: AudioHistoryState = {
  audioBuffer: pcm, sourceFileName: 'camera.mov', frames: 1, bins: 1, duration: 10,
  sampleRate: 8000, channels: 1, spectrogram: { tiles: [], channels: 1, peakPower: 1, frames: 1 },
};
const source = { file: new File(['movie'], 'camera.mov'), audioStart: .25, offset: .25, videoEnd: 8 };

test('picture stays in the available viewport after dragging, resizing, and rotation', () => {
  for (const ratio of [16 / 9, 9 / 16, 1, 3.8]) {
    for (const [width, height] of [[320, 180], [390, 520], [1200, 770], [750, 102], [360, 45]]) {
      const area = { width, height, ratio };
      for (const size of [-300, 140, 380, 5000]) {
        for (const delta of [-800, 0, 1000]) {
          const placement = placeVideo(area, delta, delta, size);
          const box = videoRect(area, placement);
          assert.ok(box.top > 0 && box.left > 0 && box.width > 0 && box.height > 0);
          assert.ok(box.left + box.width < width && box.top + box.height < height);
          const rotated = videoRect({ ratio, width: height, height: width }, placement);
          assert.ok(rotated.left + rotated.width < height && rotated.top + rotated.height < width);
        }
      }
      const start = videoRect(area, initialPlacement);
      assert.ok(Math.abs(start.left + start.width - width + start.gap) < 1e-6);
    }
  }
});

test('video follows the document through edits and alternate track selection and releases on close', () => {
  const store = useAppStore.getState();
  store.loadAudioDocument(file, undefined, source);
  assert.ok(useAppStore.getState().videoVisible);
  store.pushAudioHistory({ ...file });
  store.undo();
  assert.equal(useAppStore.getState().video, source);
  store.setVideoVisible(false);
  store.loadAudioDocument(file, undefined, { ...source, offset: .8 });
  assert.ok(!useAppStore.getState().videoVisible);
  store.closeAudioDocument();
  store.setVideoVisible(true);
  assert.equal(useAppStore.getState().video, null);
  assert.ok(!useAppStore.getState().videoVisible);
});

test('movie time respects delayed audio, missing duration and the last frame', () => {
  assert.equal(mediaTime(2, .25, 4), 2.25);
  assert.equal(mediaTime(2, .25, NaN), 2.25);
  assert.equal(mediaTime(2, .25, 2), 1.999);
  assert.equal(mediaTime(0, -.1, 4), 0);
});

test('only loops reaching the last movie frames prefer direct decoding', () => {
  const start = { id: '1', type: 'time' as const, startX: .1, endX: .33, startY: 0, endY: 1 };
  const tail = { ...start, id: '2', startX: .77, endX: .4 };
  assert.ok(!loopsToVideoEnd(source, file, null));
  assert.ok(!loopsToVideoEnd(source, file, [start]));
  assert.ok(loopsToVideoEnd(source, file, [tail, start]));
  assert.ok(loopsToVideoEnd(source, file, []));
  assert.ok(!loopsToVideoEnd({ ...source, videoEnd: 12 }, file, []));
  assert.ok(loopsToVideoEnd({ ...source, videoEnd: undefined }, file, []));
});

class Video extends EventTarget {
  src = '';
  duration = 10;
  currentTime = 0;
  paused = true;
  seeking = false;
  muted = false;
  volume = 1;
  audioTracks = [{ enabled: true }, { enabled: true }];
  readyState = 0;
  videoWidth = 640;
  videoHeight = 360;
  async play() {
    this.paused = false;
    this.muted = false; // Simulate WebKit unmuting on a new video.
  }
  pause() { this.paused = true; }
  removeAttribute() { this.src = ''; }
  load() {}
}

test('a silent inline picture follows real audio progress, loop gaps, wraps, scrubs and page visibility', async () => {
  const page = Object.assign(new EventTarget(), { hidden: false });
  const store = useAppStore.getState();
  const video = new Video();
  store.loadAudioDocument(file, undefined, source);
  Object.assign(globalThis, { window: globalThis, document: page });
  let ratio = 0;
  const stop = followNativeVideo(video as unknown as HTMLVideoElement, source, r => ratio = r, () => assert.fail());
  try {
    assert.ok(video.muted && video.src.startsWith('blob:'));
    video.readyState = 3;
    video.dispatchEvent(new Event('loadeddata'));
    assert.equal(ratio, 640 / 360);
    assert.equal(video.currentTime, .25);
    store.setIsPlaying(true);
    assert.ok(video.paused, 'wait for the audio device');
    store.setPlayheadProgress(1);
    assert.equal(video.paused, false);
    assert.ok(video.muted);
    assert.equal(video.volume, 0);
    assert.ok(video.audioTracks.every(track => !track.enabled));
    video.muted = false;
    video.dispatchEvent(new Event('volumechange'));
    assert.ok(video.muted);
    await Promise.resolve();
    await Promise.resolve();
    store.setPlayheadProgress(55);
    assert.equal(video.currentTime, 5.75);
    video.seeking = true;
    store.setPlayheadProgress(25);
    store.setPlayheadProgress(25.4);
    assert.equal(video.currentTime, 5.75);
    video.seeking = false;
    video.dispatchEvent(new Event('seeked'));
    assert.ok(Math.abs(video.currentTime - 2.79) < 1e-6);
    page.hidden = true;
    page.dispatchEvent(new Event('visibilitychange'));
    assert.ok(video.paused);
    store.setPlayheadProgress(45);
    assert.equal(video.currentTime, 4.75);
    page.hidden = false;
    page.dispatchEvent(new Event('visibilitychange'));
    assert.equal(video.paused, false);
    store.setPlayheadProgress(92);
    assert.ok(video.paused);
    assert.equal(video.currentTime, 7.999);
    store.setIsPlaying(false);
    store.setPlayheadProgress(23);
    assert.equal(video.currentTime, 2.55);
    stop();
    store.setPlayheadProgress(0);
    assert.equal(video.currentTime, 2.55);
    assert.ok(video.paused && !video.src);
  } finally {
    stop();
    store.closeAudioDocument();
    Reflect.deleteProperty(globalThis, 'window');
    Reflect.deleteProperty(globalThis, 'document');
  }
});

test('a native-only end-of-stream wrap reopens only the picture at the latest audio time', async () => {
  const page = Object.assign(new EventTarget(), { hidden: false });
  Object.assign(globalThis, { window: globalThis, document: page });
  const store = useAppStore.getState();
  store.loadAudioDocument(file, undefined, source);
  const video = new Video();
  let reloads = 0;
  video.load = () => {
    reloads++;
    video.readyState = video.currentTime = 0;
    video.seeking = false;
  };
  const stop = followNativeVideo(video as unknown as HTMLVideoElement, source, () => {}, () => assert.fail());
  const ready = () => {
    video.readyState = 4;
    video.dispatchEvent(new Event('loadeddata'));
  };
  try {
    ready();
    store.setIsPlaying(true);
    store.setPlayheadProgress(55);
    store.setPlayheadProgress(15);
    assert.equal(reloads, 0, 'an ordinary selection wrap needs only a seek');
    await Promise.resolve();
    await Promise.resolve();
    store.setPlayheadProgress(77);
    video.seeking = true;
    store.setPlayheadProgress(1);
    assert.ok(video.paused && video.src.startsWith('blob:'));
    store.setPlayheadProgress(3);
    assert.equal(reloads, 1);
    ready();
    assert.equal(video.currentTime, .55);
    assert.ok(!video.paused && video.muted);
    assert.ok(useAppStore.getState().isPlaying);
    store.setIsPlaying(false);
    video.paused = false;
    video.dispatchEvent(new Event('playing'));
    assert.ok(video.paused, 'ignore a late play event after pause');
  } finally {
    stop();
    store.closeAudioDocument();
    Reflect.deleteProperty(globalThis, 'window');
    Reflect.deleteProperty(globalThis, 'document');
  }
});
