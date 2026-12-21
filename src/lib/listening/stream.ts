export type DeliveryCodec = 'aac' | 'vorbis' | 'opus' | 'mp3' | 'flac' | 'alac' | 'pcm';
export type Policy = 'off' | 'down' | 'match' | 'limit';
export type Encoding = {
  codec: DeliveryCodec;
  bitrate: number;
  rate: number;
  depth: 16 | 24 | 32;
};
export type Streaming = Encoding & {
  kind: 'streaming';
  platform: string;
  tier: number;
  policy: Policy;
  target: number;
  ceiling: number;
};
export type Lossy = 'aac' | 'vorbis' | 'opus' | 'mp3';

export const defaultStreaming: Streaming = {
  kind: 'streaming',
  platform: 'Spotify',
  tier: 0,
  codec: 'vorbis',
  bitrate: 320,
  rate: 44100,
  depth: 24,
  policy: 'match',
  target: -14,
  ceiling: -1,
};
export function lossy(codec: DeliveryCodec): codec is Lossy {
  return codec === 'aac' || codec === 'mp3' || codec === 'opus' || codec === 'vorbis';
}
export function sameEncoding(a: Encoding, b: Encoding) {
  return (
    a.rate === b.rate &&
    (lossy(a.codec) ? a.codec === b.codec && a.bitrate === b.bitrate : !lossy(b.codec) && a.depth === b.depth)
  );
}

export function rates(codec: DeliveryCodec) {
  if (codec === 'opus') return [48000, 24000, 16000, 12000, 8000];
  if (codec === 'vorbis') return [44100, 48000];
  if (codec === 'mp3' || codec === 'aac') return [32000, 44100, 48000];
  return [0, 32000, 44100, 48000, 88200, 96000, 176400, 192000];
}
export function bitrates(codec: DeliveryCodec) {
  if (codec === 'mp3') return [32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
  if (codec === 'vorbis') return [48, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
  return [24, 32, 48, 64, 80, 96, 112, 128, 132, 160, 192, 224, 256, 288, 320];
}
export function codecSettings(v: Encoding, codec: DeliveryCodec): Encoding {
  const nearest = (xs: number[], n: number) => xs.reduce((a, b) => (Math.abs(a - n) <= Math.abs(b - n) ? a : b));
  const rate = rates(codec).includes(v.rate) ? v.rate : rates(codec)[0];
  return {
    codec,
    rate,
    bitrate: nearest(bitrates(codec), v.bitrate),
    depth: codec !== 'pcm' && v.depth === 32 ? 24 : v.depth,
  };
}
