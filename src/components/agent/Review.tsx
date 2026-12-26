import { connectHardware, createOutput, resumeOutput } from '../../lib/console/devices';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Square, Play } from 'lucide-react';
import { stopConsole, transport, useTransport } from '../../lib/console/transport';
import { resolve } from '../../agent/session';
import { record, type ReviewChange, type ReviewInfo } from '../../agent/linkState';
import { amplitude } from '../../lib/playbackGain';
import { playbackDb } from '../../lib/loudnessMatch';
import { formatTime } from '../../lib/spectrogramView';
import { useAppStore } from '../../store';

type Choice = 'Original' | 'Preview';

// Bounded, human-initiated local audition. No media passes to the agent,
// no full-track copy, and no interference with its resource handles.
let stopOther: () => void;
export default function Review({ review, changes }: { review: ReviewInfo; changes?: ReviewChange[] }) {
  const pending = useRef<AbortController>(null);
  const [loading, setLoading] = useState<Choice>();
  const context = useRef<AudioContext>(null);
  const player = useRef<{ node: AudioBufferSourceNode; fader: GainNode; origin: number }>(null);
  const [playing, setPlaying] = useState<Choice | null>(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const limit = Math.max(review.sourceLength, review.duration);
  const span = Math.min(limit, 12);
  const excerpt = (seconds: number) => Math.min(Math.max(0, seconds - 0.25), limit - span);
  const [start, setStart] = useState(excerpt(review.start));
  const name = useAppStore((s) => s.recordings.find((t) => t.id === s.activeRecording)?.name);
  function release() {
    const last = player.current;
    if (!last) return;
    player.current = null;
    const now = last.node.context.currentTime;
    last.node.onended = null;
    last.fader.gain.cancelScheduledValues(now);
    last.fader.gain.setValueAtTime(last.fader.gain.value, now);
    last.fader.gain.linearRampToValueAtTime(0, now + 0.008);
    last.node.stop(now + 0.008);
  }
  const cancel = useCallback(() => {
    pending.current?.abort();
    pending.current = null;
    setLoading(undefined);
    release();
    setPlaying(null);
  }, []);
  useEffect(() => {
    const detach = useTransport.subscribe((now, last) => {
      if (now.phase !== last.phase && ['playing', 'checking', 'recording'].includes(now.phase)) cancel();
    });
    const off = useAppStore.subscribe((s, prev) => {
      if (s.isPlaying && !prev.isPlaying) {
        cancel();
      }
    });
    return () => {
      off();
      detach();
      if (stopOther === cancel) stopOther = undefined;
      pending.current?.abort();
      release();
      void context.current?.close();
      context.current = null;
    };
  }, []);
  const audition = async (choice: Choice) => {
    setError('');
    if (stopOther !== cancel) stopOther?.();
    stopOther = cancel;
    if (choice === playing || choice === loading) {
      cancel();
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    pending.current?.abort();
    pending.current = controller;
    setLoading(choice);
    try {
      const s = useAppStore.getState();
      if (s.isPlaying) s.setIsPlaying(false);
      if (transport().phase === 'playing' || transport().phase === 'preparing') stopConsole();
      const ctx = (context.current ??= createOutput());
      await resumeOutput(ctx);
      signal.throwIfAborted();
      const pcm = changes
        ? await (
            await import('../../agent/console/render')
          ).reviewPcm(review.id, choice === 'Preview', start, span, signal)
        : resolve({
            version: choice === 'Original' ? 'current' : 'preview',
            previewId: choice === 'Preview' ? review.id : undefined,
          }).audio.audioBuffer;
      signal.throwIfAborted();
      const first = changes ? 0 : Math.floor(start * pcm.sampleRate);
      const count = Math.min(Math.ceil(span * pcm.sampleRate), pcm.length - first);
      if (count <= 0) throw Error('This take ends before the chosen excerpt.');
      const buffer = ctx.createBuffer(pcm.numberOfChannels, count, pcm.sampleRate);
      for (let c = 0; c < pcm.numberOfChannels; c++) pcm.copyTo(buffer.getChannelData(c), 0, c, first, count);
      const node = ctx.createBufferSource(),
        fader = ctx.createGain();
      node.buffer = buffer;
      connectHardware(node.connect(fader), ctx);
      const now = ctx.currentTime;
      const elapsed = player.current ? now - player.current.origin : 0;
      const offset = elapsed < buffer.duration - 0.02 ? elapsed : 0;
      release();
      const end = now + buffer.duration - offset;
      const fade = Math.min(0.008, (end - now) / 2);
      const gain = amplitude(changes ? transport().volume : playbackDb(s));
      fader.gain.setValueAtTime(0, now);
      fader.gain.linearRampToValueAtTime(gain, now + fade);
      fader.gain.setValueAtTime(gain, end - fade);
      fader.gain.linearRampToValueAtTime(0, end);
      node.onended = () => {
        if (player.current?.node === node) {
          player.current = null;
          setPlaying(null);
        }
      };
      node.start(now, offset);
      player.current = { node, fader, origin: now - offset };
      setPlaying(choice);
    } catch (e) {
      if (signal.aborted) return;
      release();
      setError(e.message);
      setPlaying(null);
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setLoading(undefined);
      }
    }
  };
  const decide = async (action: 'Apply' | 'Keep copy' | 'Discard') => {
    cancel();
    setSaving(true);
    setError('');
    try {
      const copyName =
        action === 'Keep copy'
          ? (name ?? 'Track').replace(/[\\/\x00-\x1f]/g, '-').slice(0, 80) + ' · ' + review.label
          : undefined;
      if (changes)
        await window.xpectrum.call('console_review', {
          action: action === 'Apply' ? 'apply' : 'discard',
          previewId: review.id,
        });
      else
        await window.xpectrum.call(action === 'Discard' ? 'discard' : 'apply', {
          previewId: review.id,
          ...(copyName ? { copyName } : {}),
        });
      record('You · ' + action);
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  };
  return (
    <section className="agent-review" aria-label={changes ? 'Review Console changes' : 'Review proposed edit'}>
      <div className="agent-line">
        <strong>{review.label}</strong>
        <small>
          {formatTime(start)} – {formatTime(Math.min(start + span, limit))}
        </small>
      </div>
      {changes ? (
        <>
          <small>
            Console · {changes.length} {changes.length === 1 ? 'change' : 'changes'} · One undo step
          </small>
          <ol className="agent-changes">
            {changes.map(({ summary, cueAt }, i) => (
              <li key={i}>
                {summary}
                {cueAt !== undefined && limit > span && cueAt < limit && (
                  <button
                    type="button"
                    aria-label={'Review change ' + (i + 1) + ' at ' + formatTime(cueAt)}
                    className="agent-cue"
                    onClick={() => {
                      cancel();
                      setStart(excerpt(cueAt));
                    }}
                  >
                    Go to {formatTime(cueAt)}
                  </button>
                )}
              </li>
            ))}
          </ol>
        </>
      ) : (
        <p title={name}>{name}</p>
      )}
      {limit > span && (
        <input
          type="range"
          aria-label="Excerpt start"
          min={0}
          max={limit - span}
          step={0.05}
          value={start}
          onChange={(e) => {
            cancel();
            setStart(+e.target.value);
          }}
        />
      )}
      <div className="agent-switch">
        {(['Original', 'Preview'] as const).map((choice) => (
          <button
            key={choice}
            aria-pressed={playing === choice}
            disabled={saving || start >= (choice === 'Original' ? review.sourceLength : review.duration)}
            onClick={() => audition(choice)}
          >
            {playing === choice ? <Square size={13} fill="currentColor" /> : <Play size={15} />}
            {loading === choice ? 'Stop render' : choice}
          </button>
        ))}
      </div>
      <div className="agent-decisions">
        {(['Discard', 'Keep copy', 'Apply'] as const)
          .filter((a) => !changes || a !== 'Keep copy')
          .map((a) => (
            <button
              key={a}
              disabled={saving || !!loading}
              className={a === 'Apply' ? 'agent-primary' : 'agent-secondary'}
              onClick={() => decide(a)}
            >
              {a}
            </button>
          ))}
      </div>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
