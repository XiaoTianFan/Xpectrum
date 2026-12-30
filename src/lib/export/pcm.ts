import type { AudioHistoryState } from '../../store';
export type Dither = 'off' | 'triangular' | 'highpass';
export type ExportOptions = {
  /** Linear file gain, applied after channel conversion and resampling. */
  gain?: number;
  seed?: number;
  dither?: Dither;
  format: 'wav' | 'aiff' | 'mp3';
  scope: 'all' | 'time' | 'regions' | 'inverse';
  loopPass?: boolean;
  gainEdges?: number;
  channel: 'source' | 'left' | 'right' | 'mid' | 'side';
  rate: number;
  depth: 16 | 24 | 32;
  bitrate: number;
};

export function pcmHeader(frames: number, channels: number, rate: number, depth: number, aiff: boolean) {
  const stride = channels * depth / 8;
  const bytes = frames * stride;
  const header = new ArrayBuffer(aiff ? 54 : depth === 32 ? 56 : 44);
  const view = new DataView(header);
  const size = bytes + (bytes % 2) + header.byteLength;
  if (size > 0xffffffff) throw new RangeError('This file exceeds 4 GB. Select a shorter range or a compressed format.');
  const text = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i));
  };
  if (aiff) {
    text(0, 'FORM');
    view.setUint32(4, size - 8);
    text(8, 'AIFFCOMM');
    view.setUint32(16, 18);
    view.setUint16(20, channels);
    view.setUint32(22, frames);
    view.setUint16(26, depth);
    // AIFF stores the sample rate in an 80-bit extended float.
    const exponent = Math.floor(Math.log2(rate));
    view.setUint16(28, 16383 + exponent);
    view.setUint32(30, rate * 2 ** (31 - exponent));
    text(38, 'SSND');
    view.setUint32(42, bytes + 8);
  } else {
    text(0, 'RIFF');
    view.setUint32(4, size - 8, true);
    text(8, 'WAVEfmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, depth === 32 ? 3 : 1, true);
    view.setUint16(22, channels, true);
    view.setUint32(24, rate, true);
    view.setUint32(28, rate * stride, true);
    view.setUint16(32, stride, true);
    view.setUint16(34, depth, true);
    if (depth === 32) {
      text(36, 'fact');
      view.setUint32(40, 4, true);
      view.setUint32(44, frames, true);
    }
    text(header.byteLength - 8, 'data');
    view.setUint32(header.byteLength - 4, bytes, true);
  }
  return { header, size, pad: bytes % 2 };
}

export const quantize = (x: number, scale: number) =>
  Math.max(-scale, Math.min(scale - 1, Math.round(x * scale)));

export function exactPCM(audio:Pick<AudioHistoryState,'operation'|'audioBuffer'|'sampleRate'|'sourceDepth'>, options:ExportOptions) {
  return audio.operation?.type==='load' && audio.sourceDepth>0 && audio.sourceDepth<=options.depth &&
    !audio.audioBuffer.sourcePeaks && options.rate===audio.sampleRate &&
    (options.scope==='all'||options.scope==='time') && options.channel!=='mid' && options.channel!=='side';
}

// MurmurHash3 finalizer. Mix the frame and stream keys separately so that
// two channels cannot be shifted copies of the same draw sequence. PCM
// file limits cap integer exports below 2^32 frames per channel.
function mix(x:number) {
  x=Math.imul(x^(x>>>16),0x85ebca6b);
  x=Math.imul(x^(x>>>13),0xc2b2ae35);
  return (x^(x>>>16))>>>0;
}
const uniform=(n:number,key:number)=>mix(mix(n)^key)/4294967296;
// Accept the mixer's double-precision planes directly so offline exports
// can round and dither once at the chosen output depth.
export function pcmBlock(planes: readonly (Float32Array | Float64Array)[], depth: number, aiff: boolean,
  dither:Dither='off', first=0, seed=0, stats?:{saturated:number}) {
  const noise=depth!==32 && dither!=='off';
  const keys=noise?planes.map((_,c)=>mix(seed+c*2)):null;
  const second=noise?planes.map((_,c)=>mix(seed+c*2+1)):null;
  const stride = depth / 8;
  const scale = 2 ** (depth - 1);
  const result = new ArrayBuffer(planes[0].length * planes.length * stride);
  const view = new DataView(result);
  let offset = 0;
  for (let i = 0; i < planes[0].length; i++) {
    for (let c = 0; c < planes.length; c++) {
      const x = planes[c][i];
      if (depth === 32 && !aiff) view.setFloat32(offset, x, true);
      else {
        const n=first+i;
        const add=noise ? uniform(n,keys[c])-(dither==='highpass'?uniform(n-1,keys[c]):uniform(n,second[c])) : 0;
        const rounded=Math.round(x*scale+add);
        const sample=Math.max(-scale,Math.min(scale-1,rounded));
        if(stats && rounded!==sample)stats.saturated++;
        if (depth === 32) view.setInt32(offset, sample);
        else {
          view.setUint16(offset + Number(aiff && depth === 24), sample, !aiff);
          if (depth === 24) view.setInt8(offset + (aiff ? 0 : 2), sample >> 16);
        }
      }
      offset += stride;
    }
  }
  return result;
}
