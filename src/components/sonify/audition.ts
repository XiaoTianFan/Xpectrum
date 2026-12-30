import { useEffect, useRef, useState } from 'react';
import { claimAudioSession, releaseAudioSession } from '../../lib/audioSession';
import { connectHardware, createOutput, resumeOutput } from '../../lib/console/devices';
import { clamp, type Render } from '../../lib/sonify/model';
import { targetAudio, type Target } from '../../lib/sonify/client';

type Voice = { source: AudioBufferSourceNode; gain: GainNode; at: number; seconds: number };
// Only the two playheads and the clock subscribe to the audio clock.
// Re-rendering the whole tool at the display refresh rate would also
// repeatedly reconcile large text inputs, sliders and the file chooser.
function transportClock() {
  const listeners = new Set<() => void>();
  let value = 0;
  return {
    read: () => value,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    set(next: number) {
      if (value === next) return;
      value = next;
      listeners.forEach((fn) => fn());
    },
  };
}
function fade(voice: Voice) {
  if (!voice) return;
  const { source, gain } = voice;
  const time = gain.context.currentTime;
  source.onended = null;
  gain.gain.cancelScheduledValues(time);
  gain.gain.setTargetAtTime(0, time, 0.003);
  source.stop(time + 0.02);
}

export function useAudition(
  result: Render | undefined,
  target: Target | undefined,
  fail: (reason: string) => void,
) {
  const session = useRef<{
    ctx: AudioContext;
    output: GainNode;
    voice?: Voice;
    stop: () => void;
    ready: boolean;
  }>(null);
  const [playing, setPlaying] = useState(false);
  const [clock] = useState(transportClock);
  const [loop, setLoop] = useState(false),
    [dry, setDry] = useState(false);
  const scrubbing = useRef(false);
  const refs = useRef({ result, target, loop, dry });
  refs.current = { result, target, loop, dry: dry && !!target };
  const cache = useRef(new WeakMap<Render | Target, AudioBuffer>());
  function position() {
    const voice = session.current?.voice;
    if (!voice || scrubbing.current) return clock.read();
    const seconds = (voice.gain.context.currentTime - voice.at) / voice.seconds;
    return voice.source.loop ? seconds % 1 : clamp(seconds);
  }
  const setPosition = clock.set;
  function start(n: number) {
    const player = session.current;
    const { result, target, dry, loop } = refs.current;
    if (!player?.ready || !result) return;
    const context = player.ctx;
    try {
      const which = dry ? target : result;
      let buffer = cache.current.get(which);
      if (!buffer) {
        const planes = dry ? targetAudio(target) : result.planes;
        buffer = context.createBuffer(planes.length, planes[0].length, result.rate);
        planes.forEach((p, c) => buffer.getChannelData(c).set(p));
        cache.current.set(which, buffer);
      }
      const source = context.createBufferSource(),
        gain = context.createGain();
      source.buffer = buffer;
      source.loop = loop;
      source.connect(gain);
      gain.connect(player.output);
      const time = context.currentTime,
        offset = (n >= 1 ? 0 : n) * buffer.duration;
      gain.gain.setValueAtTime(0, time);
      gain.gain.linearRampToValueAtTime(1, time + 0.006);
      fade(player.voice);
      player.voice = { source, gain, at: time - offset, seconds: buffer.duration };
      source.onended = () => {
        if (session.current?.voice?.source !== source) return;
        session.current.voice = undefined;
        setPosition(1);
        setPlaying(false);
      };
      source.start(time, offset);
      setPlaying(true);
    } catch (e) {
      player.stop();
      fail((e as Error).message);
    }
  }
  async function toggle() {
    if (playing) {
      const player = session.current;
      if (player?.voice) {
        setPosition(position());
        scrubbing.current = false;
        fade(player.voice);
        player.voice = undefined;
      } else player?.stop();
      setPlaying(false);
      return;
    }
    if (!refs.current.result) return;
    fail('');
    const stop = () => {
      if (session.current?.stop !== stop) return;
      const player = session.current;
      setPosition(position());
      scrubbing.current = false;
      session.current = null;
      setPlaying(false);
      void player.ctx.close().catch(() => {});
      releaseAudioSession(stop);
    };
    try {
      if (!session.current) {
        claimAudioSession('playback', stop);
        const ctx = createOutput(),
          output = ctx.createGain();
        session.current = { ctx, output, stop, ready: false };
        output.channelCountMode = 'explicit';
        output.channelCount = 2;
        connectHardware(output, ctx);
      }
      const player = session.current;
      setPlaying(true);
      await resumeOutput(player.ctx);
      if (player !== session.current) return;
      player.ready = true;
      if (!refs.current.result) {
        setPlaying(false);
        return;
      }
      start(clock.read());
    } catch (e) {
      session.current?.stop();
      releaseAudioSession(stop);
      fail((e as Error).message);
    }
  }
  function seek(value: number) {
    setPosition(value);
    scrubbing.current = !!session.current?.voice;
  }
  useEffect(() => {
    if (!playing) return;
    let id: number;
    const paint = () => {
      if (scrubbing.current && session.current?.voice) start(clock.read());
      scrubbing.current = false;
      setPosition(position());
      id = requestAnimationFrame(paint);
    };
    id = requestAnimationFrame(paint);
    return () => cancelAnimationFrame(id);
  }, [playing]);
  useEffect(() => {
    if (!target) setDry(false);
    if (!result) {
      session.current?.stop();
      setPosition(0);
      cache.current = new WeakMap();
    } else if (session.current?.voice) start(position());
  }, [result, dry, target]);
  useEffect(() => {
    const voice = session.current?.voice;
    if (voice) {
      // Re-anchor after wrapping so disabling repeat finishes this pass.
      voice.at = voice.gain.context.currentTime - position() * voice.seconds;
      voice.source.loop = loop;
    }
  }, [loop]);
  useEffect(() => () => session.current?.stop(), []);
  return { clock, playing, toggle, seek, loop, setLoop, dry, setDry, stop: () => session.current?.stop() };
}
