import { useEffect, useMemo, useState } from 'react';
import { type AudioHistoryState, useAppStore } from '../../store';
import { type Spectrogram } from '../../lib/audioEngine';
import { BINS, BLOCK } from '../../lib/dsp/kernel';
import { frequencyToNormalized, normalizedToFrequency } from '../../lib/spectrogramView';
import {
  makeWarp,
  withTimeline,
  mapRegions,
  scaleRegions,
  mapTime,
  segment,
  type Pitch,
  type Point,
  type Stretch,
} from '../../lib/processors/warp';
import { useTimeline } from './TimeLayer';

// Project the existing FFT onto the draft timeline while dragging. Replace
// this screen-resolution estimate with a fresh FFT of the rendered samples.
function project(audio: AudioHistoryState, edit: Pitch | Stretch, warp?: Point[]): Spectrogram {
  const { spectrogram: source, sampleRate: rate, channels, duration } = audio;
  const frames = Math.min(1200, source.frames),
    height = BINS / channels;
  const tiles = [],
    rows = new Map<number, Int16Array>();
  const frequencies = Float64Array.from({ length: height }, (_, i) => normalizedToFrequency(i / (height - 1), rate));
  for (let f = 0; f < frames; f++) {
    const j = f % BLOCK;
    if (!j) {
      const count = Math.min(BLOCK, frames - f);
      tiles.push({
        levels: new Uint16Array(count * BINS),
        peaks: new Float32Array(count),
        peakPower: source.peakPower,
      });
    }
    const t = f / Math.max(1, frames - 1);
    const x = warp ? mapTime(warp, t * warp.at(-1).y, true) / duration : t;
    const frame = Math.max(0, Math.min(source.frames - 1, Math.round(x * (source.frames - 1))));
    const src = source.tiles[Math.floor(frame / BLOCK)].levels,
      start = (frame % BLOCK) * BINS;
    const target: Uint16Array = tiles.at(-1).levels;
    let shift = 0;
    if (edit.kind === 'pitch') shift = edit.semitones + edit.cents / 100 + (edit.automate ? mapTime(edit.line, x) : 0);
    else if (!edit.preserve && warp) {
      const k = segment(warp, x * duration),
        a = warp[k],
        b = warp[k + 1];
      shift = 12 * Math.log2((b.x - a.x) / (b.y - a.y));
    }
    if (!shift) {
      target.set(src.subarray(start, start + BINS), j * BINS);
      continue;
    }
    const key = Math.round(shift * 20);
    let bins = rows.get(key);
    if (!bins) {
      const factor = 2 ** (-key / 240);
      bins = Int16Array.from(frequencies, (hz) =>
        hz * factor > rate / 2 ? -1 : Math.round(frequencyToNormalized(hz * factor, rate) * (height - 1)),
      );
      rows.set(key, bins);
    }
    for (let c = 0; c < BINS; c += height)
      for (let i = 0; i < height; i++) if (bins[i] >= 0) target[j * BINS + c + i] = src[start + c + bins[i]];
  }
  return { frames, channels, tiles, peakPower: source.peakPower };
}

export function usePreviewGraph(audio: AudioHistoryState) {
  const monitor = useAppStore((s) => s.monitor);
  const { count: sourceOvers, range } = useSampleLevels(audio);
  const drag = useTimeline((s) => s.drag);
  const selections = useAppStore((s) => s.selections);
  return useMemo(() => {
    const m = monitor?.kind === 'rendered' && monitor.listen ? monitor : null;
    const v = drag?.effect;
    const edit = v ? withTimeline(v, drag.points) : m?.effect;
    const timed = edit?.kind === 'stretch' || edit?.kind === 'pitch';
    let warp = timed ? m?.map : undefined;
    if (drag && audio && edit.kind === 'stretch') {
      const length = audio.audioBuffer.length;
      warp = makeWarp(edit, {start: 0, end: length}, audio.sampleRate, length);
    }
    const output = m?.removed ? m.difference : m?.buffer;
    // The de-clipper draws the reconstructed portion over the original
    // plateau. In difference-only mode show just the isolated waveform.
    const showOutput =
      timed ||
      (m?.trace && (edit.kind !== 'declip' || m.removed)) ||
      m?.hum ||
      edit?.kind === 'normalize' || edit?.kind === 'phase' ||
      edit?.kind === 'mixing' ||
      edit?.kind === 'coloration' ||
      edit?.kind === 'fade' ||
      edit?.kind === 'stems' ||
      edit?.kind === 'loudness';
    const buffer = !drag && output && !output.streaming && showOutput ? output : null;
    const color =
      m?.removed && edit.kind === 'declip' ? '#007b6c' : m?.removed && edit.kind === 'clipper' ? '#ca1643' : undefined;
    const spectrum =
      timed && audio ? (!drag && m?.spectrum) || project(audio, edit, warp) : (m?.spectrum ?? audio?.spectrogram);
    const wave = buffer
      ? { ...audio, audioBuffer: buffer, duration: buffer.duration, channels: buffer.numberOfChannels }
      : audio;
    const mixScale = edit?.kind === 'mixing' && buffer ? audio.audioBuffer.length / buffer.length : 1;
    const end = warp?.at(-1);
    const sourceX = (x: number) => (end ? mapTime(warp, x * end.y, true) / end.x : x);
    const displayX = (x: number) => (end ? mapTime(warp, x * end.x) / end.y : x);
    const page = m?.firstPage && !drag ? { ...m.firstPage, length: output.length } : null;
    return {
      wave,
      sourceOvers,
      // Keep the same scale across bypass and preview. A de-clipped peak
      // can exceed unity even if the original plateau was exactly flat at 1.
      range:
        monitor?.kind === 'rendered' && (monitor.effect.kind === 'declip' || buffer)
          ? Math.max(range, monitor.peak)
          : range,
      color,
      spectrum,
      output,
      page,
      selections: warp ? mapRegions(selections, warp) : scaleRegions(selections, mixScale),
      mixScale,
      duration: end?.y ?? (mixScale !== 1 ? buffer.duration : audio?.duration),
      sourceX,
      displayX,
      remap: warp && !buffer ? sourceX : null,
    };
  }, [audio, monitor, drag, selections, sourceOvers, range]);
}

// Reuse the overload scan for the waveform range, including after Apply
// and Undo. The same immutable page can appear in many history entries.
type SampleLevels = { count: number; range: number };
const levels = new WeakMap<Float32Array, SampleLevels>();
function useSampleLevels(audio: AudioHistoryState | undefined) {
  const [result, set] = useState<SampleLevels & { audio: AudioHistoryState }>();
  useEffect(() => {
    if (!audio) return;
    let timeout = 0;
    const pages = audio.audioBuffer.planes.flat();
    let i = 0,
      count = 0,
      range = 1;
    function scan() {
      const stop = performance.now() + 4;
      while (i < pages.length) {
        const page = pages[i++];
        let level = levels.get(page);
        if (!level) {
          level = { count: 0, range: 1 };
          for (let j = 0; j < page.length; j++) {
            const value = Math.abs(page[j]);
            if (value > 1) {
              level.count++;
              level.range = Math.max(level.range, value);
            }
          }
          levels.set(page, level);
        }
        count += level.count;
        range = Math.max(range, level.range);
        if (performance.now() > stop) {
          timeout = window.setTimeout(scan, 5);
          return;
        }
      }
      set({ audio, count, range });
    }
    scan();
    return () => clearTimeout(timeout);
  }, [audio]);
  return result && result.audio === audio ? result : { count: audio?.operation?.clippedSamples, range: 1 };
}

export function useOvers(audio: AudioHistoryState) {
  return useSampleLevels(audio).count;
}

export function OverloadWarning({ source }: { source: number }) {
  const m = useAppStore((s) => s.monitor);
  const preview = m && (m.kind === 'live' || m.listen);
  const count = preview ? (m.overs ?? (m.peak > 1 ? -1 : source)) : source;
  if (!count) return null;
  return (
    <div role="status" className="shrink-0 bg-amber-100 text-amber-950 text-xs text-center py-1 px-2">
      {preview ? 'Preview · ' : ''}
      {count > 0 ? count.toLocaleString() + ' sample' + (count === 1 ? '' : 's') : 'Peaks'} above 0 dBFS. Float
      preserved. Lower gain or loudness before export to avoid clipping.
    </div>
  );
}
