import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { useAppStore } from '../../store';
import { claimAudioSession, releaseAudioSession, restoreAudioSession, stopLiveInput } from '../audioSession';
import { PcmAudio } from '../dsp/pcm';
import { preparePlaybackModule } from '../playbackModule';
import { toggleAudioPlayback } from '../useAudioPlayback';
import { MeterEngine } from './engine';
import { startCapture } from './live';

function replace(t: TestContext, key: string, value: unknown) {
  const original = Object.getOwnPropertyDescriptor(globalThis, key);
  Object.defineProperty(globalThis, key, { configurable: true, value });
  t.after(() => original ? Object.defineProperty(globalThis, key, original) : Reflect.deleteProperty(globalThis, key));
}

function file() {
  const audioBuffer = PcmAudio.fromChannels([new Float32Array(4800)], 48000);
  useAppStore.getState().loadAudioDocument({
    audioBuffer, sampleRate: 48000, channels: 1, duration: 0.1, frames: 1, bins: 1,
    spectrogram: { tiles: [], channels: 1, frames: 1, peakPower: 0 }, sourceFileName: 'test.wav',
  });
}

test('the first Spectrogram Play requests media output in the gesture without accessing live input', t => {
  const events: string[] = [];
  let mode = 'auto';
  let wake: () => void;
  replace(t, 'navigator', {
    audioSession: { set type(value: string) { events.push(value); mode = value; } },
    get mediaDevices() { throw new Error('File playback must not access live input'); },
  });
  replace(t, 'AudioContext', class {
    state = 'running';
    onstatechange: () => void;
    constructor() {
      events.push('open ' + mode);
      wake = () => this.onstatechange();
    }
    async resume() { events.push('resume ' + mode); }
    async close() {}
  });

  file();
  assert.deepEqual(events, []);
  toggleAudioPlayback();
  assert.deepEqual(events, ['playback', 'open playback', 'resume playback']);
  assert.ok(useAppStore.getState().isPlaying);

  // Simulate the device waking up in a different category after an interruption.
  mode = 'play-and-record';
  wake();
  assert.equal(mode, 'playback');
  const stop = () => releaseAudioSession(stop);
  claimAudioSession('capture', stop);
  stop();
  useAppStore.getState().closeAudioDocument();
});

test('Play takes media routing before opening the device and a late microphone grant cannot steal it', async t => {
  const events: string[] = [];
  let grant: (stream: unknown) => void;
  let finishClose: () => void;
  const pending = new Promise(resolve => { grant = resolve; });
  const closing = new Promise<void>(resolve => { finishClose = resolve; });
  let mode = 'auto';
  replace(t, 'window', new EventTarget());
  replace(t, 'navigator', {
    audioSession: { set type(value: string) { mode = value; } },
    mediaDevices: { getUserMedia: () => pending },
  });
  replace(t, 'AudioContext', class {
    get sinkId() { return ''; }
    state = 'running';
    constructor(private options: { sinkId?: { type: string } }) {
      events.push('open ' + (options.sinkId?.type ?? 'device') + ' ' + mode);
    }
    async resume() { events.push('resume ' + mode); }
    close() {
      events.push('close ' + mode);
      return this.options.sinkId ? closing : Promise.resolve();
    }
  });

  const statuses: unknown[] = [];
  const cancel = startCapture('microphone', new MeterEngine(), status => statuses.push(status));
  file();
  toggleAudioPlayback();
  assert.equal(useAppStore.getState().isPlaying, true);
  assert.deepEqual(events, ['open none auto', 'resume auto', 'close auto', 'open device playback', 'resume playback']);
  assert.deepEqual(statuses, [{ kind: 'microphone' }, null]);

  // The native session may change again after the input was cancelled.
  mode = 'play-and-record';
  let released = 0;
  const track = () => ({ removeEventListener() {}, stop() { released++; } });
  grant({ getTracks: () => [track(), track()] });
  await pending;
  assert.equal(released, 2);
  assert.equal(mode, 'playback');
  mode = 'auto';
  finishClose();
  await closing;
  assert.equal(mode, 'playback');
  cancel();
  stopLiveInput();
  assert.equal(mode, 'playback');
  assert.equal(statuses.length, 2);

  const stop = () => releaseAudioSession(stop);
  claimAudioSession('capture', stop);
  assert.ok(!useAppStore.getState().isPlaying);
  assert.equal(events.at(-1), 'close playback');
  assert.equal(mode, 'auto');
  stop();
  useAppStore.getState().closeAudioDocument();
});

test('stale cleanup cannot change a newer session or reopen output after a pause', t => {
  const changes: string[] = [];
  replace(t, 'navigator', { audioSession: { set type(value: string) { changes.push(value); } } });
  const first = () => releaseAudioSession(first);
  const next = () => releaseAudioSession(next);
  claimAudioSession('capture', first);
  stopLiveInput();
  claimAudioSession('playback', next);
  changes.length = 0;
  first();
  stopLiveInput();
  claimAudioSession('playback', next);
  assert.deepEqual(changes, []);
  next();
  next();
  assert.deepEqual(changes, ['auto']);
  // An input permission sheet can outlive even the last playback.
  changes.length = 0;
  restoreAudioSession();
  assert.deepEqual(changes, ['auto']);
  claimAudioSession('capture', first);
  changes.length = 0;
  restoreAudioSession();
  assert.deepEqual(changes, []);
  first();
});

test('browsers without a writable Audio Session API still stop input before playback', t => {
  const nav = {};
  replace(t, 'navigator', nav);
  for (const session of [undefined, Object.freeze({ type: 'auto' }), null]) {
    Object.defineProperty(nav, 'audioSession', {
      configurable: true,
      get() {
        if (session === null) throw new DOMException('Denied', 'SecurityError');
        return session;
      },
    });
    let stopped = false;
    const stop = () => { stopped = true; releaseAudioSession(stop); };
    const pause = () => releaseAudioSession(pause);
    claimAudioSession('capture', stop);
    claimAudioSession('playback', pause);
    assert.equal(stopped, true);
    restoreAudioSession();
    pause();
  }
});

test('a blocked capture request closes the input even if resume also fails', async t => {
  let closed = 0;
  let rejectResume: (error: Error) => void;
  const ready = new Promise<void>((_, reject) => { rejectResume = reject; });
  replace(t, 'window', new EventTarget());
  replace(t, 'navigator', {
    mediaDevices: { getUserMedia() { throw new DOMException('Denied', 'NotAllowedError'); } },
  });
  replace(t, 'AudioContext', class {
    resume() { return ready; }
    async close() {
      closed++;
      rejectResume(new Error('Closed during resume'));
    }
  });
  const errors: string[] = [];
  startCapture('microphone', new MeterEngine(), status => {
    if (status?.error) errors.push(status.error);
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(closed, 1);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /blocked/);
});

test('output startup failure relinquishes the media session for the next source', t => {
  t.mock.method(console, 'error', () => {});
  let mode = 'auto';
  replace(t, 'navigator', { audioSession: { set type(value: string) { mode = value; } } });
  replace(t, 'AudioContext', class { constructor() { throw new Error('No output available'); } });
  file();
  toggleAudioPlayback();
  assert.equal(mode, 'auto');
  assert.equal(useAppStore.getState().isPlaying, false);
  assert.match(useAppStore.getState().processingWarning, /Playback failed/);
  useAppStore.getState().closeAudioDocument();
});

test('first Play registers one local worklet during resume and quick pauses reuse it', async t => {
  let finish: () => void;
  const opening = new Promise<void>(resolve => { finish = resolve; });
  const events: string[] = [];
  replace(t, 'navigator', {});
  replace(t, 'AudioContext', class {
    sampleRate = 48000;
    state = 'suspended';
    audioWorklet = {
      async addModule(url: string) {
        assert.ok(url.startsWith('blob:'));
        events.push('module');
        await opening;
      },
    };
    resume() { events.push('resume'); return opening; }
    async close() { events.push('close'); }
  });
  preparePlaybackModule('/* bundled playback processor */');
  file();
  assert.deepEqual(events, []);
  toggleAudioPlayback();
  assert.deepEqual(events, ['resume', 'module']);
  toggleAudioPlayback();
  toggleAudioPlayback();
  assert.deepEqual(events, ['resume', 'module', 'resume']);

  // Drop the pending output before the asynchronous browser calls finish.
  const stop = () => releaseAudioSession(stop);
  claimAudioSession('capture', stop);
  stop();
  finish();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(events.at(-1), 'close');
  assert.equal(useAppStore.getState().isPlaying, false);
  useAppStore.getState().closeAudioDocument();
});
