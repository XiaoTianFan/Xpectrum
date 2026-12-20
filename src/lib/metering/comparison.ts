import { alignedAudio } from '../processors/alignedPlayback';
import { offsetBetween, type Alignment } from '../processors/alignment';
import { PlaybackLoop, type PlaybackSource } from '../dsp/playbackLoop';
import { PcmAudio, sampleBuffer } from '../dsp/pcm';
import type { AudioHistoryState } from '../../store';
import type { Recording } from '../recordings';

export type TrackKey = Pick<Recording, 'color' | 'label'>;
export type Reference = TrackKey & { audio: PcmAudio; offset?:number };
export type Comparison = { primary: Reference; references: Reference[] };
export type ComparisonBlock = {
  primary: TrackKey;
  references: (TrackKey & { samples: Float32Array[]; rate: number; ended: boolean })[];
};

export function meterSources(files: Recording[], ids: number[], active: AudioHistoryState, match?: Alignment): Comparison | undefined {
  if (!active || ids.length < 2) return;
  const reference=files.find(f=>!f.parked)?.id;
  const references: Reference[] = [];
  let primary: Reference;
  for (const { id, color, label, parked } of files) {
    if (!ids.includes(id)) continue;
    if (!parked) primary = { color, label, audio: alignedAudio(active.audioBuffer, match?.offsets[id]) };
    else references.push({ color, label, ...(match && {offset:offsetBetween(match,reference,id)}), audio: alignedAudio(parked.audioHistory[parked.currentHistoryIndex].audioBuffer, match?.offsets[id]) });
  }
  if (primary && references.length) return { primary, references };
}

// Map both endpoints from the master clock. Rounding each block's length
// independently would let 44.1 and 48 kHz versions drift apart over time.
// Keep the native samples for true peak, loudness, pitch and the FFT.
export function readReference(clock: PlaybackSource, start: number, end: number, audio: PcmAudio,
  free?: Float32Array[], delay=0): Float32Array[] {
  const delta=Math.round(delay*audio.sampleRate);
  const ratio = audio.sampleRate / clock.sampleRate;
  const at = (sample: number) => Math.round(sample * ratio);
  const base = at(start) + delta;
  const length = at(end) - at(start);
  if (length <= 0) return [];
  if (!(clock instanceof PlaybackLoop)) {
    if (base >= audio.length || base+length<=0) return [];
    if (base<0) return audio.planes.map((_,c)=>{
      const samples=sampleBuffer(length,free?.[c]).fill(0);
      audio.copyTo(samples,-base,c,0,length+base);
      return samples;
    });
    const count = Math.min(length, audio.length - base);
    return audio.planes.map((_, c) => audio.read(c, base, count, free?.[c]));
  }
  const planes = audio.planes.map((_, c) => sampleBuffer(length, free?.[c]).fill(0));
  let present = false;
  for (let i = start; i < end;) {
    const phase = i % clock.period;
    const range = clock.ranges.find(r => phase < r.offset + r.end - r.start)!;
    const until = Math.min(end, i + (range.offset + range.end - range.start - phase));
    const source = at(range.start + phase - range.offset)+delta;
    const count = at(until) - at(i);
    if (count && source < audio.length && source+count>0) {
      present = true;
      // Do not read into a gap when two sample grids round differently.
      const valid = Math.min(count, Math.max(1, at(range.end)+delta - source));
      planes.forEach((plane, c) => audio.copyTo(plane, at(i) - at(start) - Math.min(0,source), c, Math.max(0,source),valid+Math.min(0,source)));
    }
    i = until;
  }
  return present ? planes : [];
}

export function comparisonBlock(group: Comparison, clock: PlaybackSource, start: number, end: number,
  free?: Float32Array[]): ComparisonBlock {
  let offset = clock.planes.length;
  return {
    // Only transfer the current PCM block. Never clone the parked files.
    primary: { label: group.primary.label, color: group.primary.color },
    references: group.references.map(({ label, color, audio, offset:delay=0 }) => {
      const samples = readReference(clock, start, end, audio, free?.slice(offset),delay);
      offset += samples.length;
      const ended = !(clock instanceof PlaybackLoop) && Math.round((end / clock.sampleRate+delay)*audio.sampleRate) >= audio.length;
      return { label, color, samples, rate: audio.sampleRate, ended };
    }),
  };
}

export function recycledPlanes(samples: Float32Array[], group?: ComparisonBlock) {
  return group ? samples.concat(...group.references.map(r => r.samples)) : samples;
}
