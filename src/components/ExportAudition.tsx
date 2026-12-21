import { connectHardware, createOutput, resumeOutput } from '../lib/console/devices';
import { useEffect, useRef, useState } from 'react';
import { useAppStore, type SelectionArea } from '../store';
import { claimAudioSession, releaseAudioSession } from '../lib/audioSession';
import type { PcmAudio } from '../lib/dsp/pcm';
import { excerpt } from '../lib/export/audition';
import type { ExportOptions } from '../lib/export/pcm';

type Session = { context: AudioContext; controller: AbortController; gains: GainNode[]; stop: () => void };
const modes = ['Source', 'Export', 'Difference'];
export function ExportAudition({
  audio,
  options,
  selections,
  mixPosition,
}: {
  audio: PcmAudio;
  options: ExportOptions;
  selections: SelectionArea[];
  mixPosition?: number;
}) {
  const [tail, end] = useState(false);
  const [mode, select] = useState(1);
  const [status, set] = useState<'idle' | 'preparing' | 'playing'>('idle');
  const [boost, hold] = useState(false);
  const [message, warn] = useState('');
  const current = useRef<Session>(null);
  const cache = useRef<{ position: number | 'tail'; result: Awaited<ReturnType<typeof excerpt>> }>(null);
  useEffect(() => {
    warn('');
    cache.current = null;
    return () => current.current?.stop();
  }, [audio, options, selections, tail]);
  useEffect(() => {
    const cancel = () => hold(false);
    window.addEventListener('blur', cancel);
    document.addEventListener('visibilitychange', cancel);
    return () => {
      window.removeEventListener('blur', cancel);
      document.removeEventListener('visibilitychange', cancel);
    };
  }, []);
  useEffect(() => {
    const s = current.current;
    if (!s) return;
    const time = s.context.currentTime;
    s.gains.forEach(({ gain }, i) => {
      gain.cancelScheduledValues(time);
      gain.setTargetAtTime(i === (mode === 2 && boost ? 3 : mode) ? 1 : 0, time, 0.004);
    });
  }, [mode, boost, status]);
  async function play() {
    if (current.current) {
      current.current.stop();
      return;
    }
    warn('');
    const stop = () => {
      const s = current.current;
      if (!s || s.stop !== stop) return;
      current.current = null;
      s.controller.abort();
      void s.context.close().catch(() => {});
      releaseAudioSession(stop);
      hold(false);
      set('idle');
    };
    try {
      const position = tail ? 'tail' : mixPosition ?? (useAppStore.getState().playheadProgress * audio.duration) / 100;
      claimAudioSession('playback', stop);
      const context = createOutput();
      const controller = new AbortController(),
        gains: GainNode[] = [];
      current.current = { context, controller, gains, stop };
      set('preparing');
      await resumeOutput(context);
      controller.signal.throwIfAborted();
      const result =
        cache.current?.position === position
          ? cache.current.result
          : await excerpt(audio, selections, options, position, controller.signal);
      controller.signal.throwIfAborted();
      cache.current = { position, result };
      if (result.saturated)
        warn(
          result.saturated.toLocaleString() + ' samples hit the integer limit in this loop. Lower gain before export.',
        );
      const sources = [result.dry, result.wet, result.error, result.error].map((planes, index) => {
        const buffer = context.createBuffer(planes.length, planes[0].length, options.rate);
        planes.forEach((plane, c) => {
          const data = buffer.getChannelData(c);
          if (index !== 3) data.set(plane);
          else for (let i = 0; i < data.length; i++) data[i] = Math.max(-0.25, Math.min(0.25, 100 * plane[i]));
        });
        const source = context.createBufferSource(),
          gain = context.createGain();
        source.buffer = buffer;
        source.loop = true;
        gain.gain.value = 0;
        gains.push(gain);
        connectHardware(source.connect(gain), context);
        return source;
      });
      const when = context.currentTime + 0.025;
      sources.forEach((s) => s.start(when));
      set('playing');
    } catch (e) {
      if (current.current && current.current.stop !== stop) return;
      stop();
      releaseAudioSession(stop);
      if (e.name !== 'AbortError') warn(e.message || 'Cannot play this audition.');
    }
  }
  return (
    <section className="export-audition" aria-label="PCM audition">
      <div>
        <select
          aria-label="Audition range"
          value={tail ? 'tail' : 'cursor'}
          onChange={(e) => end(e.target.value === 'tail')}
        >
          <option value="cursor">Playhead · 6 s</option>
          <option value="tail">Last 6 s</option>
        </select>
        <button type="button" className="audition-play" onClick={play}>
          {status === 'idle' ? 'Play audition' : status === 'preparing' ? 'Cancel audition' : 'Stop audition'}
        </button>
      </div>
      <div>
        {modes.map((name, i) => (
          <button
            type="button"
            key={name}
            aria-label={'Audition ' + name}
            aria-pressed={mode === i}
            onClick={() => {
              hold(false);
              select(i);
            }}
          >
            {name}
          </button>
        ))}
      </div>
      {mode === 2 ? (
        <>
          <p>Rounding error and dither only. Keep your usual listening volume.</p>
          <button
            type="button"
            disabled={status !== 'playing'}
            aria-pressed={boost}
            style={{ touchAction: 'none', userSelect: 'none' }}
            onPointerDown={(e) => {
              e.preventDefault();
              e.currentTarget.setPointerCapture(e.pointerId);
              hold(true);
            }}
            onPointerUp={() => hold(false)}
            onLostPointerCapture={() => hold(false)}
            onPointerCancel={() => hold(false)}
            onBlur={() => hold(false)}
            onKeyDown={(e) => {
              if (e.key === ' ' || e.key === 'Enter') {
                e.preventDefault();
                hold(true);
              }
            }}
            onKeyUp={() => hold(false)}
          >
            Hold +40 dB · limited
          </button>
        </>
      ) : (
        <p>
          {mode === 0
            ? 'After edits, channel mix and resampling, before rounding.'
            : 'Decoded from the same PCM bytes as the file.'}
        </p>
      )}
      {message && <p role="alert">{message}</p>}
    </section>
  );
}
