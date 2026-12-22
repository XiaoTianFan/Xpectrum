import { TruePeak } from '../metering/truePeak';
import { Resampler, type Chunk } from './render';

export type Peak = { sample: number; truePeak?: number };
export type MeasureBlock = {
  planes: Float32Array[];
  chunk: Chunk;
  ratio: number;
  last: boolean;
  intersample: boolean;
};

// Consume exactly the output channels and resampled frames the file writer
// will see. Carry each 4x interpolation filter across block boundaries and
// flush it once, so a transient at a page edge cannot evade measurement.
export class MeasureMix {
  private convert?: Resampler;
  private banks?: TruePeak[];
  private sample = 0;
  private hold = -Infinity;
  push({ planes, ratio, chunk, last, intersample }: MeasureBlock): Peak {
    this.convert ??= new Resampler(ratio);
    const block = this.convert.convert(planes, chunk);
    if (intersample) this.banks ??= block.map(() => new TruePeak());
    for (let c = 0; c < block.length; c++) {
      const p = block[c];
      for (let i = 0; i < p.length; i++) this.sample = Math.max(this.sample, Math.abs(p[i]));
      if (intersample) this.hold = Math.max(this.hold, this.banks[c].push(p, 0, last).hold);
    }
    if (!Number.isFinite(this.sample)) throw new Error('The mix contains an invalid sample. Check the channel levels.');
    return { sample: this.sample, ...(intersample && { truePeak: 10 ** (this.hold / 20) }) };
  }
}
