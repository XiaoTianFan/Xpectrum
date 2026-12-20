// Each band begins at its lower crossover. The first always starts at DC.
export type WidthBand = { hz: number; width: number; initialHz: number };
export const defaultWidths = (rate: number, width = 100): WidthBand[] =>
  [0, 120, Math.min(2500, Math.round(rate / 4))].map((hz) => ({ hz, width, initialHz: hz }));

// A third of an octave keeps neighboring transitions distinct. Reserve
// headroom below Nyquist even for low-rate recordings.
export function crossoverLimits(bands: { hz: number }[], index: number, rate: number) {
  const ratio = 2 ** (1 / 3);
  return {
    min: Math.max(20, Math.ceil(bands[index - 1].hz * ratio)),
    max: bands[index + 1] ? Math.floor(bands[index + 1].hz / ratio) : Math.floor(rate * 0.46),
  };
}

// Interpolate a band control with the zero-phase crossover response.
export function bandValueAt<T extends { hz: number }>(bands: T[], frequency: number, rate: number, value: (b: T) => number) {
  if (!frequency) return value(bands[0]);
  const f = Math.tan((Math.PI * frequency) / rate);
  let result = value(bands[0]);
  for (let i = 1; i < bands.length; i++) {
    const ratio = Math.tan((Math.PI * bands[i].hz) / rate) / f;
    result += (value(bands[i]) - value(bands[i - 1])) / (1 + ratio ** 8);
  }
  return result;
}

export function widthAt(bands: WidthBand[], frequency: number, rate: number) {
  return bandValueAt(bands, frequency, rate, (b) => b.width);
}

// Fourth-order high pass in both directions. The resulting zero-phase
// transition is half amplitude at the crossover and rolls off at 48 dB/oct.
export function zeroPhaseHighpass(x: Float32Array, rate: number, hz: number) {
  const w = (2 * Math.PI * hz) / rate;
  const c = Math.cos(w);
  const section=(angle:number)=>{
    const alpha=Math.sin(w)*Math.cos(angle);
    return {b:(1+c)/(2*(1+alpha)),a1:-2*c/(1+alpha),a2:(1-alpha)/(1+alpha)};
  };
  const a=section(Math.PI/8),b=section(3*Math.PI/8);
  // Cascade the two sections without rounding or writing intermediate
  // samples. Initialize to steady DC at the first endpoint in each pass.
  for (const direction of [1, -1]) {
    const first = direction === 1 ? 0 : x.length - 1;
    const end = direction === 1 ? x.length : -1;
    let x1=-a.b*x[first],x2=-x1,y1=0,y2=0;
    for(let i=first;i!==end;i+=direction){
      const v=a.b*x[i],middle=v+x1;
      x1=x2-2*v-a.a1*middle;
      x2=v-a.a2*middle;
      const u=b.b*middle,y=u+y1;
      y1=y2-2*u-b.a1*y;
      y2=u-b.a2*y;
      x[i]=y;
    }
  }
}

// Process only post-pan Side. Adjacent equal widths cancel exactly, and
// the number of bands never increases the size of the scratch buffers.
export function applyWidths(
  left: Float32Array,
  right: Float32Array,
  rate: number,
  bands: WidthBand[],
  progress?: (n: number) => void,
) {
  const n = left.length;
  if (!n || !bands.length) return;
  const base = bands[0].width / 100;
  const changes = bands
    .slice(1)
    .map(({ hz, width }, i) => ({ hz, delta: (width - bands[i].width) / 100 }))
    .filter((b) => b.delta);
  if (!changes.length) {
    if (base === 1) return;
    for (let i = 0; i < n; i++) {
      const mid = (left[i] + right[i]) / 2;
      const side = ((left[i] - right[i]) * base) / 2;
      left[i] = mid + side;
      right[i] = mid - side;
    }
    return;
  }

  // Retain the previous block's unprocessed side samples. Nine cycles of
  // overlap let the slowest filter settle before reaching the audible block.
  const slowest = Math.min(...changes.map((b) => Math.min(b.hz, rate / 2 - b.hz)));
  const pad = Math.min(n - 1, Math.ceil((9 * rate) / slowest));
  const block = Math.min(n, Math.max(131072, pad));
  const source = new Float32Array(block + 2 * pad);
  const scratch = new Float32Array(source.length);
  for (let start = 0; start < n; start += block) {
    const count = Math.min(block, n - start);
    const read = Math.min(count + pad, n - start);
    if (start) source.copyWithin(0, block, block + pad);
    for (let i = 0; i < read; i++) source[pad + i] = (left[start + i] - right[start + i]) / 2;
    // Odd reflection at the actual file boundaries avoids a spurious step.
    if (!start) for (let i = 1; i <= pad; i++) source[pad - i] = 2 * source[pad] - source[pad + i];
    const last = pad + read - 1;
    for (let i = 1; i <= count + pad - read; i++) source[last + i] = 2 * source[last] - source[last - i];

    for (let i = 0; i < count; i++) {
      const k = start + i;
      left[k] = (left[k] + right[k]) / 2;
      right[k] = base * source[pad + i];
    }
    const work = scratch.subarray(0, count + 2 * pad);
    for (const { hz, delta } of changes) {
      work.set(source.subarray(0, work.length));
      zeroPhaseHighpass(work, rate, hz);
      for (let i = 0; i < count; i++) right[start + i] += delta * work[pad + i];
    }
    for (let k = start; k < start + count; k++) {
      const mid = left[k],
        side = right[k];
      left[k] = mid + side;
      right[k] = mid - side;
    }
    progress?.((start + count) / n);
  }
}
