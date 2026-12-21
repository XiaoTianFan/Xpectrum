import { hardwarePrefix } from '../../lib/listening/window';
import { sameEncoding } from '../../lib/listening/stream';
import { deliveryPrefix } from '../../lib/listening/delivery';
import { colorBlend } from '../../lib/processors/colorMix';
import { compileStretch } from '../../lib/dsp/stretch';
import { useEffect, useState } from 'react';
import { useAppStore } from '../../store';
import type { Effect, Rendered } from '../../lib/processors/model';
import { PcmAudio } from '../../lib/dsp/pcm';
import { analyzeEffect, processEffect } from '../../lib/processors/render';
import { timeReader } from '../../lib/processors/retime';
import { previewMix } from '../../lib/stems/mix';
import { separated } from '../../lib/stems/session';
import { useTimeline } from './TimeLayer';
import { mapTime, withTimeline, type Pitch, type Stretch } from '../../lib/processors/warp';

// The monitor is disposable. Only Apply locks the editor or creates an audio revision.
// Every listener also checks its owning revision before publishing a result.
export function usePreview(committed: Effect, audio: PcmAudio, disabled: boolean, armed: boolean) {
  // Audition even before pointer-up during playback. Coalesce long strokes
  // and never start a whole-file render for a transient drag position.
  const [draft, setDraft] = useState<{ original: Effect; edit: Pitch | Stretch }>(null);
  useEffect(() => {
    if (committed.kind !== 'pitch' && committed.kind !== 'stretch') return;
    let timer = 0;
    const stop = useTimeline.subscribe(({ drag }) => {
      if (!drag || drag.effect !== committed) {
        clearTimeout(timer);
        timer = 0;
        setDraft(null);
        return;
      }
      if (timer || !useAppStore.getState().isPlaying) return;
      timer = window.setTimeout(() => {
        timer = 0;
        const current = useTimeline.getState().drag;
        if (current?.effect !== committed || !current.moved) return;
        const edit = withTimeline(committed, current.points);
        setDraft({ original: committed, edit });
      }, 100);
    });
    return () => {
      clearTimeout(timer);
      stop();
    };
  }, [committed]);
  const effect = draft?.original === committed ? draft.edit : committed;
  const moving = effect !== committed;
  const scoped = effect.kind === 'repair' || effect.kind === 'fade';
  const selections = useAppStore((s) => (scoped ? s.selections : null));
  const inverted = useAppStore((s) => scoped && s.selectionInverted);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [percent, setPercent] = useState(0);
  const [bypass, setBypass] = useState<Effect>(null);
  const listen = armed && (!disabled || moving) && bypass !== effect;
  useEffect(() => {
    // The cross-recording preview follows its destination, even while the
    // source is focused. Its own controller owns both the learner and monitor.
    if (effect.kind === 'ambience') return;
    if (effect.kind === 'pitch' || (effect.kind === 'stretch' && effect.preserve && effect.algorithm === 'music'))
      void compileStretch().catch(() => {});
    const { setMonitor } = useAppStore.getState();
    setError('');
    setPending(false);
    setPercent(0);
    if (!listen) {
      if (!useAppStore.getState().isProcessing) {
        const m = useAppStore.getState().monitor;
        // Dragging Mix through dry bypass should not discard the expensive
        // wet layer. Drop the previous blend and any streaming reader.
        const dry =
          armed && effect.kind === 'coloration' && !effect.mix && !effect.output && colorBlend(audio, effect, m);
        if (dry) setMonitor({ kind: 'rendered', effect, buffer: audio, color: dry.layer, listen: false, peak: 0 });
        else
          setMonitor(
            bypass === effect && m?.kind === 'rendered' && m.effect === effect ? { ...m, listen: false } : null,
          );
      }
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    const valid = () => {
      const s = useAppStore.getState();
      return (
        !signal.aborted &&
        !s.isProcessing &&
        s.audioHistory[s.currentHistoryIndex]?.audioBuffer === audio &&
        s.trackTools[effect.kind] === committed &&
        (s.processorPanel ?? 'eq') === effect.kind &&
        (!scoped || s.selections === selections) &&
        (!scoped || s.selectionInverted === inverted) &&
        s.activeTab === 'edit'
      );
    };
    const timed = effect.kind === 'pitch' || effect.kind === 'stretch';
    const live = effect.kind === 'eq' && effect.phase === 'low';
    const current = useAppStore.getState().monitor;
    const blend = effect.kind === 'coloration' ? colorBlend(audio, effect, current) : undefined;
    let ready = current?.kind === 'rendered' && current.effect === effect && !current.buffer.streaming ? current : null;
    if (live) setMonitor({ kind: 'live' });
    if (ready) setMonitor({ ...ready, listen: true, removed: false });
    const quick = async () => {
      if (ready) return;
      if (blend) {
        setMonitor({ kind: 'rendered', effect, buffer: blend.preview(), color: blend.layer, listen: true, peak: 0 });
        return;
      }
      if (effect.kind === 'stems') {
        const data = separated(audio, effect.model);
        if (!data || !valid()) return;
        const buffer = previewMix(audio, data, effect);
        setMonitor({ kind: 'rendered', effect, buffer, listen: true, peak: 0 });
        return;
      }
      if (!timed) return;
      const span = { start: 0, end: audio.length };
      const reader = await timeReader(audio, effect, span);
      if (!valid() || ready) return;
      let peak = 0,
        firstPage: Rendered['firstPage'];
      const buffer = PcmAudio.stream(
        audio.sampleRate,
        audio.numberOfChannels,
        reader.size,
        reader.chunk,
        (from, count) => {
          const part = reader.read(from, count);
          const previous = peak;
          for (const channel of part) for (let i = 0; i < count; i++) peak = Math.max(peak, Math.abs(channel[i]));
          if (!firstPage) firstPage = { from, part };
          else if (previous <= 1 && peak > 1)
            queueMicrotask(() => {
              const m = useAppStore.getState().monitor;
              if (valid() && m?.kind === 'rendered' && m.buffer === buffer) setMonitor({ ...m, peak });
            });
          return part;
        },
        'continuous',
      );
      const time = (audio.duration * useAppStore.getState().playheadProgress) / 100;
      const cursor = Math.min(buffer.length - 1, Math.round(mapTime(reader.map, time) * audio.sampleRate));
      buffer.read(0, cursor, 1);
      setMonitor({ kind: 'rendered', effect, buffer, firstPage, listen: true, peak, map: reader.map });
    };
    if (!ready) {
      setPending(!live);
      void quick().catch(() => {}); // The full worker remains the fallback.
    }
    const progressive = effect.kind === 'streaming' || effect.kind === 'microphone' || effect.kind === 'systems';
    let prefix: ReturnType<typeof deliveryPrefix> | ReturnType<typeof hardwarePrefix>;
    let unsubscribe: (() => void) | undefined;
    // Hardware jobs publish a bounded block window at the cursor. Codec
    // jobs publish completed decoded pages. Never arm a partial result
    // where a loop, alignment or seek could read unrendered samples.
    const cached =
      effect.kind === 'streaming' &&
      current?.kind === 'rendered' &&
      current.effect.kind === 'streaming' &&
      sameEncoding(current.effect, effect)
        ? current.delivery
        : undefined;
    const early = () => {
      if (!progressive || !valid() || ready || audio.duration < 6) return;
      const s = useAppStore.getState();
      prefix ??= effect.kind === 'streaming' ? deliveryPrefix(audio, effect, cached) : hardwarePrefix(audio, effect);
      if (!prefix) return;
      const { partial, buffer } = prefix;
      const start = 'start' in partial ? partial.start : 0;
      const m = s.monitor;
      const active = m?.kind === 'rendered' && m.buffer === buffer;
      const cursor = (audio.length * s.playheadProgress) / 100;
      const enough =
        cursor >= start &&
        (partial.through === audio.length || partial.through >= cursor + Math.max(40960, 2 * audio.sampleRate));
      if (!enough || s.isLooping || s.audition || s.speed !== 1 || s.alignmentPreview || s.alignment) {
        if (active) {
          prefix = undefined;
          setMonitor(null);
        }
      } else if (!active) {
        setMonitor({ kind: 'rendered', effect, buffer, listen: true, peak: 0, delivery: cached });
      }
    };
    const finish = async () => {
      try {
        if (!valid()) return;
        if (progressive && !ready) {
          // Don't keep an abandoned, unfinished reader during a new encode.
          if (current?.kind === 'rendered' && current.buffer.streaming && !cached) setMonitor(null);
          early();
          unsubscribe = useAppStore.subscribe((s, old) => {
            if (
              s.playheadProgress !== old.playheadProgress ||
              s.speed !== old.speed ||
              s.isLooping !== old.isLooping ||
              s.audition !== old.audition ||
              s.alignment !== old.alignment ||
              s.alignmentPreview !== old.alignmentPreview
            )
              early();
          });
        }
        let lastUpdate = performance.now() + 250;
        ready ??= await processEffect(audio, effect, signal, (amount) => {
          if (progressive) early();
          const now = performance.now();
          if (now - lastUpdate > 100 && valid()) {
            setPercent(Math.min(99, Math.round(amount * 100)));
            lastUpdate = now;
          }
        });
        if (!valid()) return;
        unsubscribe?.();
        setPending(false);
        if (live) {
          setMonitor({ kind: 'live', overs: ready.overs, peak: ready.peak });
          return;
        }
        const result: Rendered = { ...ready, listen: true, removed: false };
        setMonitor(result);
        if (
          (result.changed ||
            timed ||
            effect.kind === 'coloration' ||
            effect.kind === 'systems' ||
            effect.kind === 'microphone' ||
            effect.kind === 'streaming' ||
            effect.kind === 'stems' ||
            (effect.kind === 'mixing' && effect.delay)) &&
          !result.spectrum
        ) {
          // Analysis runs independently, so a canvas failure cannot mute audio.
          const state = useAppStore.getState();
          const analysis = await analyzeEffect(
            result,
            { signal, update: () => {} },
            state.audioHistory[state.currentHistoryIndex],
          );
          const active = useAppStore.getState().monitor;
          if (valid() && active?.kind === 'rendered' && active.buffer === result.buffer && active.effect === effect)
            setMonitor({ ...active, spectrum: analysis.spectrogram });
        }
      } catch (e) {
        unsubscribe?.();
        if (!valid()) return;
        setPending(false);
        const m = useAppStore.getState().monitor;
        if (!live && !(m?.kind === 'rendered' && m.effect === effect && (!progressive || !m.buffer.streaming)))
          setMonitor(null);
        setError(e instanceof Error ? e.message : 'Unable to update preview.');
      }
    };
    // Coalesce continuous drags. A short local edit or pointwise change
    // can be heard after about one frame of quiet on the input control.
    const fast =
      effect.kind === 'fade' ||
      (audio?.duration <= 90 &&
        (effect.kind === 'normalize' ||
          effect.kind === 'gate' ||
          effect.kind === 'mixing' ||
          (effect.kind === 'image' && !effect.advanced)));
    const timer = moving
      ? 0
      : window.setTimeout(
          finish,
          ready ? 0 : timed || blend || effect.kind === 'stems' ? 200 : live ? 280 : fast ? 22 : 65,
        );
    return () => {
      clearTimeout(timer);
      unsubscribe?.();
      controller.abort();
    };
  }, [audio, committed, effect, listen, bypass, selections, inverted, moving, armed]);
  return { pending, percent, error, listen, toggle: () => setBypass(listen ? effect : null) };
}
