// A worker receives fresh transferred arrays on every preview. Their
// identity is the immutable PCM revision in render.ts. Keep only derived
// measurements from the active tool, never those inputs.
type Field = number | Float32Array | Float64Array;
type Result = Record<string, Field> | null;
type Entry = { compute: unknown; settings: number[]; data: Result; bytes: number };

function footprint(data: Result) {
  let size = 0;
  if (data) for (const field of Object.values(data)) if (typeof field !== 'number') size += field.buffer.byteLength;
  return size;
}

export class Measurements {
  private source = 0;
  private tool = '';
  private entries: Entry[] = [];
  private bytes = 0;
  constructor(private readonly capacity = 8 * 1024 * 1024) {}

  forSource(source: number | undefined, tool: string) {
    if (!source || source !== this.source || tool !== this.tool) {
      this.entries.length = 0;
      this.bytes = 0;
      this.source = source ?? 0;
      this.tool = tool;
    }
    return source ? this : undefined;
  }

  // One measurement per channel. All inputs except the immutable PCM
  // itself are numeric parameters and participate in exact invalidation.
  read<I, P extends number[], T extends Result>(
    channel: number,
    compute: (input: I, ...settings: P) => T,
    input: I,
    ...settings: P
  ): T {
    return this.readCompact(channel, compute, undefined, input, ...settings);
  }

  readCompact<I, P extends number[], T extends Result>(
    channel: number,
    compute: (input: I, ...settings: P) => T,
    compact: ((data: T) => T) | undefined,
    input: I,
    ...settings: P
  ): T {
    const old = this.entries[channel];
    if (old) {
      if (
        old.compute === compute &&
        old.settings.length === settings.length &&
        settings.every((v, i) => v === old.settings[i])
      )
        return old.data as T;
      this.bytes -= old.bytes;
      this.entries[channel] = undefined;
    }
    const data = compute(input, ...settings);
    let retained = data,
      bytes = footprint(data);
    if (compact && this.bytes + bytes > this.capacity) {
      retained = compact(data);
      bytes = footprint(retained);
    }
    if (this.bytes + bytes <= this.capacity) {
      this.entries[channel] = { compute, settings, data: retained, bytes };
      this.bytes += bytes;
    }
    return data;
  }
}

export function renderedPeaks(planes: Float32Array[]) {
  let peak = 0,
    overs = 0;
  for (const plane of planes) {
    for (let i = 0; i < plane.length; i++) {
      const value = Math.abs(plane[i]);
      peak = Math.max(peak, value);
      if (value > 1) overs++;
    }
  }
  if (!Number.isFinite(peak)) throw Error('Invalid audio output. Reduce the gain or check the source.');
  return {peak, overs};
}
