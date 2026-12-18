// Research only. No dither code is imported by the application.
// Run with node --import tsx bench/dither.mjs or bundle this file for a browser.
import { pcmBlock } from '../src/lib/export/pcm.ts';

const rate = 48000;
const scale = 32768;
const modes = ['current', 'flat', 'high-pass'];

// A counter makes an excerpt seekable without running the PRNG from zero.
// Fixed keys for a reproducible stereo experiment. MurmurHash3 finalizer.
function uniform(i, key) {
  let v = i ^ key;
  v = Math.imul(v ^ (v >>> 16), 0x85ebca6b);
  v = Math.imul(v ^ (v >>> 13), 0xc2b2ae35);
  return ((v ^ (v >>> 16)) >>> 0) / 4294967296;
}

function render(planes, start, mode) {
  if (mode === 'current') return pcmBlock(planes, 16, false);
  const output = new DataView(new ArrayBuffer(planes[0].length * 4));
  for (let c = 0; c < 2; c++) {
    const a = c ? 0x9ec40662 : 0x6f9d136b;
    const b = c ? 0x508a1c71 : 0xc32ca483;
    const channel = planes[c];
    let previous = uniform(start - 1, a);
    for (let j = 0; j < channel.length; j++) {
      const i = start + j;
      const u = uniform(i, a);
      const noise = u - (mode === 'flat' ? uniform(i, b) : previous);
      previous = u;
      const sample = Math.round(channel[j] * scale + noise);
      output.setInt16(j * 4 + c * 2, Math.max(-scale, Math.min(scale - 1, sample)), true);
    }
  }
  return output.buffer;
}

function measure(mode) {
  const x = Float32Array.from({ length: rate * 10 }, (_, i) => 1e-5 * Math.sin(2 * Math.PI * 997 * i / rate));
  const view = new DataView(render([x, x], 0, mode));
  const seek = 96321;
  const excerpt = x.subarray(seek, seek + 16385);
  const preview = new DataView(render([excerpt, excerpt], seek, mode));
  for (let i = 0; i < excerpt.length; i++) {
    if (preview.getUint32(i * 4) !== view.getUint32((i + seek) * 4)) throw Error('Excerpt mismatch');
  }
  let xx = 0, xy = 0, ll = 0, rr = 0, lr = 0;
  for (let i = 0; i < x.length; i++) {
    const y = view.getInt16(i * 4, true) / scale;
    const left = y - x[i], right = view.getInt16(i * 4 + 2, true) / scale - x[i];
    xx += x[i] ** 2;
    xy += x[i] * y;
    ll += left ** 2;
    rr += right ** 2;
    lr += left * right;
  }
  const toneRatio = xy / xx, errorRmsLsb = Math.sqrt(ll / x.length) * scale, errorCorrelation = lr / Math.sqrt(ll * rr);
  if (mode !== 'current' && (Math.abs(toneRatio - 1) > .025 || Math.abs(errorRmsLsb - .5) > .01 ||
      Math.abs(errorCorrelation) > .01)) throw Error('Unexpected error statistics');
  return { mode, toneRatio, errorRmsLsb, errorCorrelation };
}

// Time the quantization and packed byte writes, excluding source generation,
// resampling, file I/O, worker startup and encoding. Rotate test order.
const frames = 30 * rate;
const left = Float32Array.from({ length: frames }, (_, i) => .45 * Math.sin(2 * Math.PI * 997 * i / rate));
const right = Float32Array.from({ length: frames }, (_, i) => .4 * Math.sin(2 * Math.PI * 413 * i / rate));
const block = 32768;
const blocks = Array.from({ length: Math.ceil(frames / block) }, (_, i) =>
  [left, right].map(channel => channel.subarray(i * block, (i + 1) * block)));
let checksum = 0;
const times = modes.map(() => []);
const results = modes.map(measure);
for (let run = 0; run < 12; run++) {
  for (let i = 0; i < modes.length; i++) {
    const index = (i + run) % modes.length;
    const start = performance.now();
    for (let j = 0; j < blocks.length; j++) {
      const out = render(blocks[j], j * block, modes[index]);
      checksum += new DataView(out).getInt16(0, true);
    }
    const elapsed = performance.now() - start;
    if (run >= 3) times[index].push(elapsed);
  }
}
console.log(JSON.stringify({ frames, checksum, results: results.map((r, i) =>
  ({ ...r, medianMs: times[i].sort((a, b) => a - b)[4] })) }, null, 2));
