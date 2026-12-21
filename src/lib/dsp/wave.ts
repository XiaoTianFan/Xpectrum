export type Wave = {
  channels: number;
  rate: number;
  bits: number;
  float: boolean;
  stride: number;
  offset: number;
  length: number;
};

function sampleReader(wave: Wave) {
  if (wave.float) return wave.bits === 32
    ? (data: DataView, i: number) => data.getFloat32(i, true)
    : (data: DataView, i: number) => data.getFloat64(i, true);
  switch (wave.bits) {
    case 8: return (data: DataView, i: number) => (data.getUint8(i) - 128) / 128;
    case 16: return (data: DataView, i: number) => data.getInt16(i, true) / 32768;
    case 24: return (data: DataView, i: number) =>
      (data.getUint16(i, true) + data.getInt8(i + 2) * 65536) / 8388608;
    default: return (data: DataView, i: number) => data.getInt32(i, true) / 2147483648;
  }
}

// Deinterleave one channel directly into history storage. The extra STFT
// samples at a block's right edge are read-only and never enter a page twice.
export function waveChannel(wave: Wave, bytes: DataView, channel: number, shared = false) {
  const { stride, bits, float } = wave;
  const length = bytes.byteLength / stride;
  const pcm = shared ? new Float32Array(new SharedArrayBuffer(length * 4)) : new Float32Array(length);
  let i = channel * (bits / 8);
  const sample = sampleReader(wave);
  if (float) {
    for (let j = 0; j < pcm.length; j++, i += stride) {
      const value = sample(bytes, i);
      pcm[j] = Number.isFinite(value) && Math.abs(value) <= 3.402823466e38 ? value : 0;
    }
  } else {
    for (let j = 0; j < pcm.length; j++, i += stride) pcm[j] = sample(bytes, i);
  }
  return pcm;
}
