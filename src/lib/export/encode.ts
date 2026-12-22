import { pcmBlock, quantize, type ExportOptions } from './pcm';
import { outputGain, Resampler, type Chunk } from './render';
import type { Mp3Encoder } from '@breezystack/lamejs';

export type EncodeJob = {
  options: ExportOptions; ratio: number; chunk: Chunk; planes: Float32Array[]; last: boolean;
};

export class Encoder {
  readonly stats={saturated:0};
  private frames=0;
  private mp3?: Mp3Encoder;
  private resampler?: Resampler;

  async encode({ options, ratio, chunk, planes, last }: EncodeJob) {
    this.resampler ??= new Resampler(ratio);
    const data = outputGain(this.resampler.convert(planes, chunk), options.gain);
    if (options.format !== 'mp3') {
      const packed=pcmBlock(data, options.depth, options.format==='aiff',options.dither,this.frames,options.seed,this.stats);
      this.frames+=data[0].length;
      return [packed];
    }
    if (!this.mp3) {
      const { Mp3Encoder } = await import('@breezystack/lamejs');
      this.mp3 = new Mp3Encoder(data.length, options.rate, options.bitrate);
    }
    const [l, r] = data.map(plane => Int16Array.from(plane, x => {
      if (x < -1 || x > 1) this.stats.saturated++;
      return quantize(x, 32768);
    }));
    const bytes = [this.mp3.encodeBuffer(l, r).slice().buffer as ArrayBuffer];
    if (last) bytes.push(this.mp3.flush().slice().buffer as ArrayBuffer);
    return bytes;
  }
}
