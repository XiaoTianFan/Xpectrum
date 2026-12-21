// Called from room-profile.py, using the same PCM and FFT kernel as the editor.
import { readFileSync } from 'node:fs';
import { wasmKernel } from '../src/lib/dsp/kernel.ts';
import { learnRoom } from '../src/lib/processors/roomProfile.ts';
import { dereverb, defaultDereverb } from '../src/lib/processors/envelope.ts';

const fft = wasmKernel(
  new WebAssembly.Instance(new WebAssembly.Module(readFileSync(new URL('../src/lib/dsp/kernel.wasm', import.meta.url)))),
);
const rows = [];
for (let i = 0; i < Number(process.argv[3]); i++) {
  const data = new Float32Array(Uint8Array.from(readFileSync(process.argv[2] + '/' + i + '.pcm')).buffer);
  const wet = data.subarray(data.length / 2);
  function error(samples) {
    let sum = 0;
    for (let j = 0; j < samples.length; j++) sum += (samples[j] - data[j]) ** 2;
    return sum;
  }
  const initial = error(wet);
  function score(profile) {
    const result = dereverb([wet], 16000, defaultDereverb, () => {}, fft, profile);
    return 10 * Math.log10(initial / error(result.planes[0]));
  }
  const room = learnRoom([wet], 16000, fft);
  rows.push([room.decay, score(), score(room)]);
}
console.log(JSON.stringify(rows));
