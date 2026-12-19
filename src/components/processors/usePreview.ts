import { useEffect, useState } from 'react';
import { useAppStore } from '../../store';
import type { Effect, Rendered } from '../../lib/processors/model';
import { selectionSpans } from '../../lib/dsp/playbackLoop';
import { PcmAudio } from '../../lib/dsp/pcm';
import { processEffect } from '../../lib/processors/render';
import { processAudioToSpectrogram } from '../../lib/audioEngine';
import { timeReader } from '../../lib/processors/retime';
import { previewMix } from '../../lib/stems/mix';
import { separated } from '../../lib/stems/session';
import { useTimeline } from './TimeLayer';
import { mapTime, type Pitch, type Stretch } from '../../lib/processors/warp';

let factory: Promise<typeof import('virtual:offline-stretch')>;
const warm = () => (factory ??= import('virtual:offline-stretch'));
const init = async () => (await warm()).default();

// The monitor is disposable. Only Apply locks the editor or creates history.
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
        const edit =
          committed.kind === 'pitch' ? { ...committed, line: current.points } : { ...committed, pins: current.points };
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
  const scoped = effect.kind === 'repair' || effect.kind === 'stretch' || effect.kind === 'fade';
  const selections = useAppStore((s) => (scoped ? s.selections : null));
  const inverted = useAppStore((s) => effect.kind === 'repair' && s.selectionInverted);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [percent, setPercent] = useState(0);
  const [bypass, setBypass] = useState<Effect>(null);
  const listen = armed && (!disabled || moving) && bypass !== effect;
  useEffect(() => {
    if (effect.kind === 'pitch' || effect.kind === 'stretch') void warm().catch(() => {});
    const { setMonitor } = useAppStore.getState();
    setError('');
    setPending(false);
    setPercent(0);
    if (!listen) {
      if (!useAppStore.getState().isProcessing) {
        const m = useAppStore.getState().monitor;
        setMonitor(bypass === effect && m?.kind === 'rendered' && m.effect === effect ? { ...m, listen: false } : null);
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
        s.activeTab === 'edit'
      );
    };
    const timed = effect.kind === 'pitch' || effect.kind === 'stretch';
    const live = effect.kind === 'eq' && effect.phase === 'low';
    const current = useAppStore.getState().monitor;
    let ready = current?.kind === 'rendered' && current.effect === effect && !current.buffer.streaming ? current : null;
    if (live) setMonitor({ kind: 'live' });
    if (ready) setMonitor({ ...ready, listen: true, removed: false });
    const quick = async () => {
      if (ready) return;
      if (effect.kind === 'stems') {
        const data = separated(audio, effect.model);
        if (!data || !valid()) return;
        const buffer = previewMix(audio, data, effect);
        setMonitor({ kind: 'rendered', effect, buffer, listen: true, peak: 0 });
        return;
      }
      if (!timed) return;
      const span =
        effect.kind === 'stretch' && effect.range >= 0
          ? selectionSpans(selections, audio.length)[effect.range]
          : { start: 0, end: audio.length };
      if (!span) return;
      const reader = await timeReader(audio, effect, span, init);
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
    const finish = async () => {
      try {
        if (!valid()) return;
        let lastUpdate = performance.now() + 250;
        ready ??= await processEffect(audio, effect, signal, (amount) => {
          const now = performance.now();
          if (now - lastUpdate > 100 && valid()) {
            setPercent(Math.min(99, Math.round(amount * 100)));
            lastUpdate = now;
          }
        });
        if (!valid()) return;
        setPending(false);
        if (live) {
          setMonitor({ kind: 'live', overs: ready.overs, peak: ready.peak });
          return;
        }
        const result: Rendered = { ...ready, listen: true, removed: false };
        setMonitor(result);
        if ((timed || effect.kind === 'stems') && !result.spectrum) {
          // Analysis runs independently, so a canvas failure cannot mute audio.
          const analysis = await processAudioToSpectrogram(result.buffer, { signal, update: () => {} });
          if (valid() && useAppStore.getState().monitor === result)
            setMonitor({ ...result, spectrum: analysis.spectrogram });
        }
      } catch (e) {
        if (!valid()) return;
        setPending(false);
        const m = useAppStore.getState().monitor;
        if (!live && !(m?.kind === 'rendered' && m.effect === effect)) setMonitor(null);
        setError(e instanceof Error ? e.message : 'Unable to update preview.');
      }
    };
    const timer = moving
      ? 0
      : window.setTimeout(finish, ready ? 0 : timed || effect.kind === 'stems' ? 200 : live ? 280 : 65);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [audio, committed, effect, listen, bypass, selections, inverted, moving]);
  return { pending, percent, error, listen, toggle: () => setBypass(listen ? effect : null) };
}
