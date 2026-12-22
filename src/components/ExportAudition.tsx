import { connectHardware, createOutput, resumeOutput } from '../lib/console/devices';
import { useEffect, useRef, useState } from 'react';
import { useAppStore, type SelectionArea } from '../store';
import { claimAudioSession, releaseAudioSession } from '../lib/audioSession';
import type { PcmAudio } from '../lib/dsp/pcm';
import { excerpt } from '../lib/export/audition';
import type { ExportOptions } from '../lib/export/pcm';
import type { LossyFile } from '../lib/export/compressedAudition';

export type PrepareAudition = (
  signal: AbortSignal,
  step: (fraction: number) => void,
) => Promise<{ audio: PcmAudio; options: ExportOptions }>;

type Session = { context: AudioContext; controller: AbortController; gains: GainNode[]; stop: () => void };
const modes = ['Source', 'Export', 'Difference'];
export function ExportAudition({
  audio,
  options,
  selections,
  mixPosition,
  compressed,
  onPreparing,
}: {
  audio: PcmAudio | PrepareAudition;
  options: ExportOptions;
  selections: SelectionArea[];
  mixPosition?: number;
  compressed?: LossyFile;
  onPreparing?: (busy: boolean) => void;
}) {
  const [range, setRange] = useState('cursor');
  const [progress, setProgress] = useState(0);
  const plain = !compressed && options.depth === 32 && options.format === 'wav';

  const [mode, select] = useState(1);
  const selected = plain || (compressed && mode === 2) ? 1 : mode;
  const [status, set] = useState<'idle' | 'preparing' | 'playing'>('idle');
  const [boost, hold] = useState(false);
  const [message, warn] = useState('');
  useEffect(() => {
    if (status !== 'preparing' || !onPreparing) return;
    onPreparing(true);
    return () => onPreparing(false);
  }, [status, onPreparing]);
  const current = useRef<Session>(null);
  const cache = useRef<{ position: number | 'tail'; result: Awaited<ReturnType<typeof excerpt>> }>(null);
  useEffect(() => {
    warn('');
    cache.current = null;
    return () => current.current?.stop();
  }, [audio, options, selections, range, compressed, mixPosition]);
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
      gain.setTargetAtTime(i === (selected === 2 && boost ? 3 : selected) ? 1 : 0, time, 0.004);
    });
  }, [selected, boost, status]);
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
      const position =
        range === 'tail'
          ? 'tail'
          : range === 'head'
            ? 0
            : typeof audio === 'function'
              ? (mixPosition ?? 0)
              : (useAppStore.getState().playheadProgress * audio.duration) / 100;
      claimAudioSession('playback', stop);
      const context = createOutput();
      const controller = new AbortController(),
        gains: GainNode[] = [];
      current.current = { context, controller, gains, stop };
      set('preparing');
      setProgress(0);
      await resumeOutput(context);
      controller.signal.throwIfAborted();
      const { signal } = controller;
      let result = cache.current?.position === position ? cache.current.result : undefined;
      if (!result) {
        const ready =
          typeof audio === 'function'
            ? await audio(signal, (f) => setProgress(Math.round(f * 0.9 * 100)))
            : { audio, options };
        signal.throwIfAborted();
        const pcm: ExportOptions = compressed
          ? { ...ready.options, format: 'wav', depth: 32, dither: 'off' }
          : ready.options;
        result = await excerpt(ready.audio, selections, pcm, position, signal);
        if (compressed) {
          setProgress(95);
          const { compressedAudition } = await import('../lib/export/compressedAudition');
          try {
            result.wet = await compressedAudition(result.dry, ready.options, compressed, signal);
          } catch (e) {
            signal.throwIfAborted();
            throw new Error((e as Error).message || 'This browser cannot decode the compressed audition.');
          }
        }
        signal.throwIfAborted();
        cache.current = { position, result };
      }
      if (result.saturated)
        warn(
          result.saturated.toLocaleString() + ' samples hit the integer limit in this loop. Lower gain before export.',
        );
      const signals =
        plain || compressed ? [result.dry, result.wet] : [result.dry, result.wet, result.error, result.error];
      const sources = signals.map((planes, index) => {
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
    <section className="export-audition" aria-label={compressed ? 'Codec audition' : 'PCM audition'}>
      <div>
        <select aria-label="Audition range" value={range} onChange={(e) => setRange(e.target.value)}>
          <option value="cursor">Playhead · 6 s</option>
          {typeof audio === 'function' && <option value="head">First 6 s</option>}
          <option value="tail">Last 6 s</option>
        </select>
        <button
          type="button"
          className="audition-play"
          onClick={play}
          aria-label={status === 'preparing' ? 'Cancel audition' : undefined}
        >
          {status === 'idle'
            ? 'Play audition'
            : status === 'preparing'
              ? progress
                ? 'Cancel · ' + progress + '%'
                : 'Cancel audition'
              : 'Stop audition'}
        </button>
      </div>
      {!plain && (
        <div>
          {(compressed ? modes.slice(0, 2) : modes).map((name, i) => (
            <button
              type="button"
              key={name}
              aria-label={'Audition ' + name}
              aria-pressed={selected === i}
              onClick={() => {
                hold(false);
                select(i);
              }}
            >
              {name}
            </button>
          ))}
        </div>
      )}
      {plain ? (
        <p>Listen to the rendered floating-point mix before downloading.</p>
      ) : compressed ? (
        <p>
          {selected === 0
            ? 'Mix before compression.'
            : 'This excerpt is encoded and decoded at the chosen bit rate. Packet boundaries can differ in the full file.'}
        </p>
      ) : selected === 2 ? (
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
