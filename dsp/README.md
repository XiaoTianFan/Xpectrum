# Browser audio engine

Audio stays on the device. The application ships the compiled modules
in `src/lib/dsp/`. Vite fingerprints the modules and the worker scripts. Neither Vercel nor contributors working on the UI need Rust.

## Rebuilding the kernels

The checked-in modules were built with Rust 1.90.0 and no third-party crates.
Run these commands from the repository root with rustup installed.

```sh
rustup toolchain install 1.90.0 --profile minimal --target wasm32-unknown-unknown
RUSTUP_TOOLCHAIN=1.90.0 npm run build:dsp
npm run test:dsp
npm run test:stems
npm run test:watermark
npm run build
```

Commit the source and binary together. To check reproducibility, rebuild and
run `git diff --exit-code -- src/lib/dsp/*.wasm` against a clean checkout.
See [the benchmark instructions](../docs/PERFORMANCE.md) for browser measurements
and [the processing guide](../docs/WHOLE-TRACK.md) for the 22 editor tools.

## Timeline waveforms

The waveform module builds 128 min/max pairs plus a page-wide pair for an immutable 16,384-frame PCM page. The two-page WebAssembly memory stays separate from playback. The UI copies out the small index and shares it across clips, zoom levels and undo. Partial pages and browsers without WebAssembly SIMD use JavaScript. Both paths read the original samples at the edges of a pixel so peaks stay on their side of an edit.

## Filtering and sample-rate conversion

`convolution.rs` supplies double-precision FFT convolution for linear-phase EQ
and Hilbert phase rotation. `oversample.rs` shares polyphase antialias filters
between Clipper and Coloration. It returns the filtered change to the dry
signal. `varispeed.rs` handles band-limited variable-speed playback for time
edits and the pitch shifter. Each has a TypeScript fallback and numerical
comparisons in the DSP suite.

## Time and pitch

`elastic.rs` takes four analysis positions at a time. Each WebAssembly instance owns
its phase and overlap history and consumes one bounded input slice per call. Its
`init` export returns the planar input address, with a stride of window length
plus eight hops. `run` receives the three offsets relative to the first position
and a discontinuity flag. It returns four synthesis hops per channel and four periodicity values. Use the
same scalar and SIMD builds as in `dsp/stretch.mjs` when testing in Node.
`periodic.rs` checks for stable harmonics. `rhythm.rs` accelerates the transient
alignment search and overlap-add for the rhythm path.

Both builds share `fourier.rs` with the stem engine, now including 16,384-point
windows for 192 kHz recordings. The quadrature weights for the two lowest bins
can be reproduced with `python dsp/vocoder_window.py` and NumPy. The ordinary
build has no Python dependency. The dedicated rate converter in `varispeed.rs`
handles fractional-sample positions before and after the phase vocoder.

## Stem separation

`separator.rs` implements the quantized feed-forward and recurrent layers for
Lite and Fast. The two builds share all model dimensions and parameters.
The scalar module uses `lanes.rs` for browsers without SIMD. Only the selected
module is downloaded. `fourier.rs` supplies the common four-frame transform,
`lite.rs` handles native-rate prediction, and `spectral.rs` and `resample.rs`
handle the Open-Unmix transform and sample clock. The Detail engine also uses these
transform and resampling routines.

Detail uses `scnet.rs`. Its 24 steps expose each encoder, recurrent operation, domain
transform and decoder to worker progress reporting. The three models share
`matrix.rs` and `simd.rs` for integer dot products and gated activations.
The packed weight layouts are fixed by `stem_models.py` and `scnet_index.py`.
Regenerate them whenever the pinned models or serialization change. The
worker reads the data into its own WebAssembly memory and releases that
memory when a job ends. Always create typed views after any allocation that
could grow linear memory.
See [stem separation](../docs/STEM-SEPARATION.md) for weight sources, runtime
requirements, training instructions and measurements.

## True-peak ceiling

`ceiling.rs` implements the shared SIMD polyphase filter bank for Loudness, Normalize and Clipper. `trueCeiling.ts`
supplies the coefficients, the scalar fallback and the gain correction. Measurements
cover the [BS.1770-5 Annex 2](https://www.itu.int/rec/R-REC-BS.1770) example interpolator,
the editor's 4× meter, and five 16× reconstruction filters of different lengths
and bandwidths. Check the original sample grid, zero-padded tails and reflected file edges too.

The detector works in 16-sample groups. Summing each reconstruction filter
by parts twice expresses its output as a combination of the two center
samples and weighted second differences. Bound the first term with the local
sample maximum and the residual with the largest absolute second difference
in the full filter halo. This lets the detector skip intervals that cannot
raise the relevant maximum or trigger a correction. Include a rounding margin
for the single-precision SIMD path.

The true-peak Clipper starts by attenuating the neighborhoods of overs, with a flat span covering the
longest filter, short ramps and 0.075 dB of correction margin. Remeasure on
the actual returned float samples. If local correction exposes another over,
repeat locally and then fall back to a channel trim if necessary. A failed
verification blocks applying an unverified render. Different reconstruction
filters can return slightly different levels. Recheck after further processing
or encoding.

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
| `peak_survey` | PCM chunk with one neighbour each side and a candidate budget | Extrema, counts of equal adjacent samples at each extreme and candidate plateau starts |
| `peak_pair` | Two gap boundaries, full neighbouring samples and prediction order | Success flag and two double-precision Burg polynomials at `peak_models` |
| `peak_projection` | Four overlapping frames, lag count and spectral floor | Overlap-added gradient and four correlation rows for De-clip |
| `room_covariance` | Real, imaginary and weight planes with lag and tap spacing | Complex normal equations for De-reverb |

Band reads and writes accept widths up to 1,025 for full real spectra
including the Nyquist coefficient. The display can still request a smaller
range.

Job ranges are half-open. Dirty ranges in history metadata are inclusive.
