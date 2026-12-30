// The audio worklet pushes a packet as soon as it fills. These are spare
// buffers, never a queue in the speaker path. WebKit can postpone delivery
// of recycled packets during a large redraw (e.g. opening a live scope).
// Allow six seconds at common rates, cap the extra reserve at high rates,
// and retain the original two-second minimum even at very high rates.
export function meterPool(rate: number) {
  const frames = Math.max(256, 2 ** Math.round(Math.log2(rate / 47)));
  const capacity = (3 * 1024 * 1024) / (2 * Float32Array.BYTES_PER_ELEMENT);
  const spare = Math.max(2 * rate, Math.min(6 * rate, capacity));
  return Array.from({ length: Math.ceil(spare / frames) }, () => [new Float32Array(frames), new Float32Array(frames)]);
}
