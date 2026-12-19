import { execFileSync } from 'node:child_process';
import { chmodSync } from 'node:fs';

for (const name of ['kernel', 'ceiling']) {
  const output = `src/lib/dsp/${name}.wasm`;
  execFileSync('rustc', [
    '--edition', '2021', '--target', 'wasm32-unknown-unknown', '--crate-type', 'cdylib',
    '-C', 'opt-level=3', '-C', 'target-feature=+simd128', '-C', 'panic=abort', '-C', 'strip=symbols',
    `dsp/${name}.rs`, '-o', output,
  ], { stdio: 'inherit' });
  chmodSync(output, 0o644);
}
