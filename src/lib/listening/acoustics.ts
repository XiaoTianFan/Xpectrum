import { available, blocks } from './flow';
import { hardwareBlock } from './window';
import type { AcousticPath, Hardware, HardwareReadings } from './hardware';
import type { Convolution } from '../processors/convolution';
import type { Oversampler } from '../processors/oversample';
import type { Measurements } from '../processors/measurements';
import type { Trace } from '../processors/dynamics';
import { Loudness } from '../metering/loudness';
import { characterFlow } from './character';
import { clamp, ratio } from './response';
import { toneFlow, roomFlow } from './stage';
import { flutterFlow, telephone } from './transport';

type Engines = {
  convolution: Convolution;
  oversampler?: Oversampler;
  converter?: WebAssembly.Module;
  cache?: Measurements;
};
function loudness(x: Float32Array[], rate: number) {
  const meter = new Loudness(rate, 'offline');
  meter.push(x[0], x[1], false, 0, 0);
  return { lufs: meter.snapshot(false).integrated };
}
export function imageWidth([l, r]: Float32Array[], width: number) {
  if (!r || width === 1) return;
  for (let i = 0; i < l.length; i++) {
    const m = 0.5 * (l[i] + r[i]),
      s = 0.5 * width * (l[i] - r[i]);
    l[i] = m + s;
    r[i] = m - s;
  }
}

export function emulate(
  planes: Float32Array[],
  rate: number,
  v: Hardware,
  path: AcousticPath,
  engines: Engines,
  progress: (p: number) => void,
  publish?: (from: number, through: number) => void,
) {
  const input = (engines.cache?.read(0, loudness, planes, rate) ?? loudness(planes, rate)).lufs;
  let trace: Trace,
    reduction = 0;
  progress(0.08);
  if (!path.bypass) {
    if (path.stage) imageWidth(planes, path.stage.width);
    // Fold mono before the nonlinear stage so the two copies cannot
    // distort independently or leave stereo residue on hard-panned audio.
    const dry = planes.length === 2 && path.stage?.width === 0 ? [planes[0]] : planes;
    // A mic's placement and capsule feed its electronics. Speaker
    // electronics drive the transducers and the listening space.
    if (path.phone) telephone(dry, rate, v.amount / 100, engines.converter);
    const inlet = v.kind === 'microphone' ? toneFlow(dry, rate, path.tone, engines.convolution, available) : available;
    const color = characterFlow(dry, rate, path.nonlinear, v, engines.oversampler, inlet);
    let feed = color.feed;
    if (path.wow) feed = flutterFlow(dry, rate, path.wow, feed);
    if (v.kind === 'systems') feed = toneFlow(dry, rate, path.tone, engines.convolution, feed, path.stage);
    const length = planes[0].length;
    if (planes.length !== dry.length)
      feed = blocks(length, 1, feed, (a, b) => planes[1].set(planes[0].subarray(a, b), a));
    if (path.cabinet) feed = roomFlow(planes, rate, path.cabinet, feed);
    // Bound time to first sound without restarting any filter. Publish
    // only complete samples. A loudness match depends on the last frame.
    const size = hardwareBlock;
    const trim = ratio(v.trim);
    for (let start = 0; start < length; start += size) {
      const end = Math.min(length, start + size);
      feed(end);
      if (!v.match) {
        if (v.trim) scaleSamples(planes, trim, start, end);
        publish?.(start, end);
      }
      progress(0.08 + (0.8 * end) / length);
    }
    ({ trace, reduction } = color.read());
  }
  let gain = v.trim;
  if (v.match && !path.bypass) {
    const raw = loudness(planes, rate).lufs;
    if (Number.isFinite(input - raw)) gain += clamp(input - raw, -12, 12);
    if (gain) scaleSamples(planes, ratio(gain), 0, planes[0].length);
    else {
      progress(1);
      return { hardware: { input, output: raw, gain, reduction }, trace };
    }
  } else if (path.bypass && gain) scaleSamples(planes, ratio(gain), 0, planes[0].length);
  // Recheck the absolute loudness gate when applying a gain change.
  const output = path.bypass && !gain ? input : loudness(planes, rate).lufs;
  const hardware: HardwareReadings = { input, output, gain, reduction };
  progress(1);
  return { hardware, trace };
}

function scaleSamples(planes: Float32Array[], gain: number, start: number, end: number) {
  for (const x of planes) for (let i = start; i < end; i++) x[i] *= gain;
}
