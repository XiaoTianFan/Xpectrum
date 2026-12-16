# Browser audio engine

Audio stays on the device. The application ships the compiled module in
`src/lib/dsp/kernel.wasm`. The standard Vite build fingerprints it and both
worker scripts. Neither Vercel nor contributors working on the UI need Rust.

## Rebuilding the kernel

The checked-in module was built with Rust 1.90.0 and no third-party crates.
Run these commands from the repository root with rustup installed.

```sh
rustup toolchain install 1.90.0 --profile minimal --target wasm32-unknown-unknown
RUSTUP_TOOLCHAIN=1.90.0 npm run build:dsp
npm run test:dsp
npm run test:watermark
npm run build
```

Commit the source and binary together. To check reproducibility, rebuild and
run `git diff --exit-code -- src/lib/dsp/kernel.wasm` against a clean checkout.
See [the benchmark instructions](../docs/PERFORMANCE.md) for browser measurements.

## Processing and memory

- `audioEngine.ts` splits a document into 256-frame tiles. The scheduler in
  `src/lib/dsp/pool.ts` uses up to four workers. On long spans each worker
  can queue one block behind the running block so the next transform need
  not wait for a main-thread round trip. Replies carry a job index. If a
  worker fails, the page recovers both blocks from the original PCM.
  Workers share the compiled module and have separate linear memories.
  No cross-origin isolation or SharedArrayBuffer is needed.
- The signal is Float32 PCM. A 2,048-sample Hann window advances by 512 samples.
  The real transform packs even and odd samples into a half-sized complex
  radix-4 FFT. Each SIMD lane represents a different frame. Stereo channels
  are processed independently. The JS FFT is the fallback when SIMD or
  WebAssembly is unavailable. Blocked workers fall back to yielding between
  jobs on the page.
- The display stores the exponent and eight high mantissa bits of positive
  float32 power for each displayed Mel row, plus a full-precision peak per
  frame. Truncation contributes less than 0.017 dB of error for normal powers.
  A lookup table maps these values over the same 80 dB display range. Only
  the display uses this representation. Gain, fingerprints, playback and
  export all use the original or edited float samples.
- `mask.ts` merges affected time spans. A single time, frequency or rectangle
  selection uses fractional pixel coverage. Curved and combined selections
  use consistently aligned canvas strips so overlapping jobs agree at edges.
- A gain edit transforms the **change** in each selected bin, multiplies by the
  synthesis window, divides by the sum of squared overlapping windows and adds
  the result to the original samples. An edited window can affect three
  neighboring frames on either side. Jobs read a margin and own disjoint PCM
  ranges. SIMD groups are aligned across jobs to preserve summation order.
  Samples outside contributing windows, including a trailing partial hop,
  stay untouched. Peaks are reduced across tiles after each edit.
- Undo states share unchanged spectrogram tiles and 16,384-sample PCM pages.
  Scratch copies are transferred to workers. The playback worklet receives
  just the changed pages on small edits and undo. No history buffer is detached.
- A separate fingerprint worker materializes complex bins up to the highest
  carrier only for embedding or detection. It verifies a fresh transform of the
  edited PCM before committing an embed. The private key stays out of detection
  jobs.

## Kernel interface

`src/lib/dsp/kernel.ts` owns the typed views. Call `input()` first to initialize
the workspace before reading memory. All pointer exports are byte offsets.
The fixed workspace accepts 268 frames including overlap and SIMD padding.

| Call | Inputs | Outputs |
| --- | --- | --- |
| `analyze` | PCM and row-to-bin map | Frame-major display levels and peaks |
| `gain` | PCM, 8-bit mask and linear gain minus one | Windowed overlap-add deltas |
| `mix` | Deltas, source PCM, normalization table, frame and owned sample bounds | Updated PCM at the start of input, clipped sample count |
| `read_band` | PCM, up to 64 frames and requested width | Real then imaginary values for each frame |
| `inverse_band` | Real and imaginary differences in the same layout | Windowed overlap-add deltas |

Job ranges are half-open. Dirty ranges in history metadata are inclusive.
