import type { Infer } from './network';
import { prepareGroup } from './unmix';

async function remoteGroup(engine: Uint8Array, offset: number, weights: ArrayBuffer[]): Promise<Infer> {
  const worker = new Worker(new URL('./unmix.worker.ts', import.meta.url), { type: 'module' });
  let listening = false;
  function send(data: unknown, transfer: Transferable[] = []) {
    return new Promise<Float32Array[]>((resolve, reject) => {
      const post = () => {
        try {
          worker.postMessage(data, transfer);
        } catch (e) {
          reject(e);
        }
      };
      worker.onmessage = ({ data: reply }) => {
        if (reply.listening) {
          if (!listening) {
            listening = true;
            post();
          }
        } else if (reply.error) reject(Error(reply.error));
        else resolve(reply.out);
      };
      worker.onerror = worker.onmessageerror = (event: Event) => {
        event.preventDefault();
        reject(Error('Parallel separation unavailable.'));
      };
      if (listening) post();
    });
  }
  await send({ engine, offset, weights }, weights);
  return (input, frames) => send({ input, frames });
}

export async function unmix(
  engine: Uint8Array,
  weights: ArrayBuffer[],
  threads: number,
  compat: boolean,
  prepared: (fraction: number) => void,
  step: (fraction: number) => void,
) {
  const width = weights.length / threads;
  let ready = 0;
  // Count the input transform, each completed network and reconstruction.
  // Single-core devices report every source even during a long section.
  let completed = 0;
  const done = (n = 1) => {
    completed += n;
    step((completed + 1) / 6);
  };
  let dsp: Awaited<ReturnType<typeof prepareGroup>>['dsp'];
  const groups = await Promise.all(
    Array.from({ length: threads }, async (_, i) => {
      const offset = i * width;
      const chunk = weights.slice(offset, offset + width);
      let run: Infer;
      if (i === 0) {
        const local = await prepareGroup(engine, offset, chunk, compat, done);
        run = local.predict;
        dsp = local.dsp;
      } else run = await remoteGroup(engine, offset, chunk);
      prepared(++ready / threads);
      return run;
    }),
  );

  let shared: Float32Array;
  const infer: Infer = async (input, frames) => {
    completed = 0;
    done(0);
    if (threads === 1) return groups[0](input, frames);
    if (shared?.length !== input.length) shared = new Float32Array(new SharedArrayBuffer(input.byteLength));
    shared.set(input);
    // Dispatch remote work before blocking here on the first source.
    const pending = groups.slice(1).map(async (run) => {
      const output = await run(shared, frames);
      done(output.length);
      return output;
    });
    const local = groups[0](input, frames);
    return (await Promise.all([local, ...pending])).flat();
  };
  return { infer, dsp };
}
