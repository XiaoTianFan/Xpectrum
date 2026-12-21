import type { AcousticPath, Hardware, HardwareReadings } from './hardware';
import type { Convolution } from '../processors/convolution';
import type { Oversampler } from '../processors/oversample';
import type { Measurements } from '../processors/measurements';
import type { Trace } from '../processors/dynamics';
import { Loudness } from '../metering/loudness';
import { character } from './character';
import { clamp, ratio } from './response';
import { toneStage, roomField } from './stage';
import { flutter, telephone } from './transport';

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
    if (v.kind === 'microphone') {
      toneStage(dry, rate, path.tone, engines.convolution);
      progress(0.33);
    }
    if (path.phone) telephone(dry, rate, v.amount / 100, engines.converter);
    ({ trace, reduction } = character(dry, rate, path.nonlinear, v, engines.oversampler));
    progress(0.45);
    if (path.wow) flutter(dry, rate, path.wow);
    if (v.kind === 'systems') toneStage(dry, rate, path.tone, engines.convolution, path.stage);
    if (planes.length !== dry.length) planes[1].set(planes[0]);
    progress(0.7);
    if (path.cabinet) roomField(planes, rate, path.cabinet, (f) => progress(0.7 + f * 0.18));
  }
  const raw = path.bypass ? input : loudness(planes, rate).lufs;
  const adjust = v.match && Number.isFinite(input - raw) ? clamp(input - raw, -12, 12) : 0;
  const gain = adjust + v.trim;
  const scale = ratio(gain);
  if (gain) for (const channel of planes) for (let j = 0; j < channel.length; j++) channel[j] *= scale;
  // Recheck the absolute loudness gate when applying a gain change.
  const output = gain ? loudness(planes, rate).lufs : raw;
  const hardware: HardwareReadings = { input, output, gain, reduction };
  progress(1);
  return { hardware, trace };
}
