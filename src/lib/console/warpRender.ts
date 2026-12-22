import { PAGE_SIZE, PcmAudio, SLAB_SIZE, sharedPCM } from '../dsp/pcm';
import { timeReader } from '../processors/retime';
import type { ClipWarp } from './model';

export type WarpRequest = { pages: Float32Array[][]; rate: number; length: number; edit: ClipWarp };
export type WarpResponse = { pages?: Float32Array[][]; progress?: number; error?: string };

// Render in the source's sample clock. Resampling for a device or a mixdown
// still happens once at the same stage as for unedited clips. Form slabs in
// the worker that the Console can borrow without another full-length copy.
export async function renderWarp({ pages, rate, length, edit }: WarpRequest, progress: (p: number) => void) {
  const input = PcmAudio.fromPages(pages, rate, length);
  const reader = await timeReader(input, edit, { start: 0, end: length });
  const output: Float32Array[][] = pages.map(() => []);
  let last = performance.now();
  for (let i = 0; i < reader.size; i += SLAB_SIZE) {
    const size = Math.min(SLAB_SIZE, reader.size - i);
    const blocks = pages.map(() =>
      sharedPCM ? new Float32Array(new SharedArrayBuffer(4 * size)) : new Float32Array(size),
    );
    for (let j = 0; j < size; j += 4096) {
      const count = Math.min(size - j, 4096);
      reader.read(
        i + j,
        count,
        undefined,
        blocks.map((b) => b.subarray(j, j + count)),
      );
      if (performance.now() - last >= 70) {
        last = performance.now();
        progress((i + j + count) / reader.size);
      }
    }
    for (let c = 0; c < pages.length; c++)
      for (let start = 0; start < size; start += PAGE_SIZE)
        output[c].push(blocks[c].subarray(start, start + PAGE_SIZE));
  }
  return output;
}
