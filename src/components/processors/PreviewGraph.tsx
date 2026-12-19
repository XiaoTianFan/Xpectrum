import { useEffect, useMemo, useState } from 'react';
import { type AudioHistoryState, useAppStore } from '../../store';
import { type Spectrogram } from '../../lib/audioEngine';
import { BINS, BLOCK } from '../../lib/dsp/kernel';
import { selectionSpans } from '../../lib/dsp/playbackLoop';
import { frequencyToNormalized, normalizedToFrequency } from '../../lib/spectrogramView';
import {
  makeWarp,
  mapRegions,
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
  const drag = useTimeline((s) => s.drag);
  const selections = useAppStore((s) => s.selections);
  return useMemo(() => {
    const m = monitor?.kind === 'rendered' && monitor.listen ? monitor : null;
    const v = drag?.effect;
    const edit = v ? (v.kind === 'pitch' ? { ...v, line: drag.points } : { ...v, pins: drag.points }) : m?.effect;
    const timed = edit?.kind === 'stretch' || edit?.kind === 'pitch';
    let warp = timed ? m?.map : undefined;
    if (drag && audio && edit.kind === 'stretch') {
      const length = audio.audioBuffer.length;
      const span = edit.range < 0 ? { start: 0, end: length } : selectionSpans(selections, length)[edit.range];
      if (span) warp = makeWarp(edit, span, audio.sampleRate, length);
    }
    const output = m?.removed ? m.difference : m?.buffer;
    const buffer = !drag && output && !output.streaming && (timed || m.trace || m.hum || edit.kind === 'fade' || edit.kind === 'stems') ? output : null;
    const spectrum = timed && audio ? (!drag && m?.spectrum) || project(audio, edit, warp) : m?.spectrum ?? audio?.spectrogram;
    const wave = buffer
      ? { ...audio, audioBuffer: buffer, duration: buffer.duration, channels: buffer.numberOfChannels }
      : audio;
    const end = warp?.at(-1);
    const sourceX = (x: number) => (end ? mapTime(warp, x * end.y, true) / end.x : x);
    const displayX = (x: number) => (end ? mapTime(warp, x * end.x) / end.y : x);
    const page = m?.firstPage && !drag ? { ...m.firstPage, length: output.length } : null;
    return {
      wave,
      spectrum,
      output,
      page,
      selections: warp ? mapRegions(selections, warp) : selections,
      duration: end?.y ?? audio?.duration,
      sourceX,
      displayX,
      remap: warp && !buffer ? sourceX : null,
    };
  }, [audio, monitor, drag, selections]);
}

const counts = new WeakMap<Float32Array, number>();
export function useOvers(audio: AudioHistoryState) {
  const [result, set] = useState<{ audio: AudioHistoryState; count: number }>();
  useEffect(() => {
    let timeout = 0;
    const pages = audio.audioBuffer.planes.flat();
    let i = 0,
      count = 0;
    function scan() {
      const stop = performance.now() + 4;
      while (i < pages.length) {
        const page = pages[i++];
        let n = counts.get(page);
        if (n === undefined) {
          n = 0;
          for (let j = 0; j < page.length; j++) if (Math.abs(page[j]) > 1) n++;
          counts.set(page, n);
        }
        count += n;
        if (performance.now() > stop) {
          timeout = window.setTimeout(scan, 5);
          return;
        }
      }
      set({ audio, count });
    }
    scan();
    return () => clearTimeout(timeout);
  }, [audio]);
  return result?.audio === audio ? result.count : audio.operation?.clippedSamples;
}

export function OverloadWarning({ audio }: { audio: AudioHistoryState }) {
  const source = useOvers(audio);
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
