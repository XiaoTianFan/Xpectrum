import { readFileSync } from 'node:fs';
import { retime } from '../../src/lib/processors/retime.ts';
import { simdRate } from '../../src/lib/processors/varispeed.ts';
const wasm = (name: string) =>
  new WebAssembly.Module(readFileSync(new URL('../../src/lib/dsp/' + name + '.wasm', import.meta.url)));
const elastic = wasm('elastic'),
  rate = simdRate(new WebAssembly.Instance(wasm('varispeed')));
export async function time(planes: Float32Array[], hz: number, opt: Parameters<typeof retime>[2]) {
  return (
    await retime(
      planes,
      hz,
      opt,
      { start: 0, end: planes[0].length },
      () => {},
      async () => new WebAssembly.Instance(elastic),
      rate,
    )
  ).planes;
}
