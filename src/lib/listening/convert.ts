import { PAGE_SIZE } from '../dsp/pcm';
import { codecEngine, converter } from './codec';
import { lossy, type Encoding } from './stream';

type Pcm = Float32Array[];

function bounds(src: number, dst: number, n: number, from: number, count: number) {
  const ratio = src / dst;
  const pad = Math.ceil(96 * Math.max(1, ratio)) + 1;
  return [Math.max(0, Math.floor(from * ratio) - pad), Math.min(n, Math.ceil((from + count) * ratio) + pad)];
}

// Continuous encoding and decoding. Never restart the encoder at PCM page
// boundaries. Only one input window and the last conversion halo stay live.
export function convertDelivery(
  planes: Pcm,
  rate: number,
  v: Encoding,
  codec: WebAssembly.Module | undefined,
  kernel: WebAssembly.Module | undefined,
  write: (page: Pcm, from: number) => void,
  pcmCode?: (sample: number) => number,
) {
  const source = planes[0].length;
  const dst = v.rate || rate;
  const length = Math.max(1, Math.round((source * dst) / rate));
  const src = rate === dst ? undefined : converter(kernel);
  const back = src ? converter(kernel) : undefined; // a suspended packet can still borrow the forward output
  // A stereo service tier can exceed the single-channel codec maximum.
  // Feed dual mono at these rates and return the center to the mono editor.
  const dual =
    planes.length === 1 &&
    ((v.codec === 'vorbis' && v.bitrate > 192) ||
      (v.codec === 'aac' && v.bitrate * 1000 > 6 * dst) ||
      (v.codec === 'opus' && v.bitrate > 256));
  const encoder = lossy(v.codec) ? codecEngine(codec, dst, dual ? 2 : planes.length, v.bitrate) : undefined;
  const block = encoder ? encoder.frame * 12 : 16384;
  const scale = 2 ** (v.depth - 1);
  let clipped = 0;
  function* packets(): Generator<Pcm, undefined> {
    for (let offset = 0; offset < length; offset += block) {
      const count = Math.min(block, length - offset);
      const [a, b] = src ? bounds(rate, dst, source, offset, count) : [offset, offset + count];
      const chunk = planes.map((x) => x.subarray(a, b));
      const input = src ? src(chunk, rate, dst, a, offset, count) : chunk;
      if (encoder) {
        if (dual) input.push(input[0]);
        for (let i = 0; i < count; i += encoder.frame) {
          const packet = encoder.push(input, i, Math.min(encoder.frame, count - i));
          if (packet[0].length) yield packet;
        }
      } else if (pcmCode) yield input.map((x) => x.map(pcmCode));
      else if (v.depth === 32) yield input;
      else {
        // Integer FLAC and ALAC decode to exactly these PCM codes. Avoid
        // dither so representable input remains bit-transparent.
        yield input.map((x) => {
          const out = new Float32Array(count);
          for (let i = 0; i < count; i++) {
            const code = Math.round(x[i] * scale);
            const q = Math.max(-scale, Math.min(scale - 1, code));
            if (code !== q) clipped++;
            out[i] = q / scale;
          }
          return out;
        });
      }
    }
    if (encoder) yield encoder.push([], 0, 0);
  }
  const packetsIn = packets();
  let pending: Pcm;
  let cursor = 0,
    kept = 0,
    base = 0;
  const capacity = Math.min(length, Math.ceil((PAGE_SIZE + 200) * Math.max(1, dst / rate)) + 8);
  const scratch = planes.map(() => new Float32Array(capacity));
  for (let offset = 0; offset < source; offset += PAGE_SIZE) {
    const count = Math.min(PAGE_SIZE, source - offset);
    const [start, end] = src ? bounds(dst, rate, length, offset, count) : [offset, offset + count];
    const n = end - start;
    if (start !== base && kept > start) for (const p of scratch) p.copyWithin(0, start - base, kept - base);
    base = start;
    while (kept < end) {
      if (!pending || cursor === pending[0].length) {
        const next = packetsIn.next();
        if (next.done || !next.value[0].length) throw Error('The codec returned an incomplete recording.');
        pending = next.value;
        cursor = 0;
      }
      const take = Math.min(end - kept, pending[0].length - cursor);
      if (dual) {
        for (let i = 0; i < take; i++)
          scratch[0][kept - start + i] = (pending[0][cursor + i] + pending[1][cursor + i]) * 0.5;
      } else
        for (let c = 0; c < planes.length; c++)
          scratch[c].set(pending[c].subarray(cursor, cursor + take), kept - start);
      kept += take;
      cursor += take;
    }
    const window = scratch.map((p) => p.subarray(0, n));
    const rendered = back ? back(window, dst, rate, start, offset, count) : window;
    write(
      rendered.map((x) => x.slice()),
      offset,
    );
  }
  // Flush remaining padding, including the last packet's size. A decoder
  // can have supplied the last requested sample before its final drain.
  for (const _ of packetsIn) {
    /* consume encoder flush */
  }
  return { kbps: encoder ? (8 * encoder.payload() * dst) / (1000 * length) : undefined, clipped, dual };
}
