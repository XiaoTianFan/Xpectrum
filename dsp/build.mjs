import { execFileSync } from 'node:child_process';
import { chmodSync } from 'node:fs';

for (const name of ['kernel', 'ceiling', 'oversample', 'convolution', 'varispeed', 'delivery', 'elastic', 'elastic-scalar', 'separator', 'separator-scalar', 'scnet', 'console', 'waveform']) {
  const scalar = name.endsWith('-scalar');
  const output = `src/lib/dsp/${name}.wasm`;
  execFileSync('rustc', [
    '--edition', '2021', '--target', 'wasm32-unknown-unknown', '--crate-type', 'cdylib',
    '-C', 'opt-level=3', '-C', scalar ? 'target-feature=-simd128' : 'target-feature=+simd128', '-C', 'panic=abort', '-C', 'strip=symbols',
    ...(name === 'waveform' ? ['-C', 'link-arg=-zstack-size=4096'] : []),
    `dsp/${name.replace(/-scalar$/, '')}.rs`, '-o', output,
  ], { stdio: 'inherit' });
  chmodSync(output, 0o644);
}
