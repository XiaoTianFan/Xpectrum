// Each stage owns an in-place prefix. It may pull a block or a look-ahead
// from its predecessor, but a previously returned prefix is immutable.
// This lets the transport hear exactly the samples that Apply will get.
export type Advance = (through: number) => void;
export const available: Advance = () => {};

export function blocks(
  length: number,
  size: number,
  input: Advance,
  process: (from: number, end: number) => void,
  lookAhead = 0,
): Advance {
  let ready = 0;
  return (through) => {
    const end = Math.min(length, Math.ceil(through / size) * size);
    if (end <= ready) return;
    input(Math.min(length, end + lookAhead));
    process(ready, end);
    ready = end;
  };
}
