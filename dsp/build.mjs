import { execFileSync } from 'node:child_process';
import { chmodSync } from 'node:fs';

const output = 'src/lib/dsp/kernel.wasm';
execFileSync('rustc', [
  '--edition', '2021', '--target', 'wasm32-unknown-unknown', '--crate-type', 'cdylib',
  '-C', 'opt-level=3', '-C', 'target-feature=+simd128', '-C', 'panic=abort', '-C', 'strip=symbols',
  'dsp/kernel.rs', '-o', output,
], { stdio: 'inherit' });
// The linker writes an executable. Vite serves this file as a static asset.
chmodSync(output, 0o644);
