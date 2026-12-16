# Browser performance

The largest speedup is in editing a small region of a long recording. The
previous gain command copied the complex spectrum for the full document,
resynthesized both channels, and rendered a new spectrogram and PNG after
every edit. The new command analyzes the affected windows, applies the
spectral change, and replaces only overlapping PCM pages and display tiles.
A full-track frequency selection can reuse a single column of gain weights.

## Measurements

The reference is [the merge of PR #1](https://github.com/XiaoTianFan/Xpectrum/commit/230342cc3154cb146d4b653966ea958a37b94c20).
Both versions ran in one headless Chromium 156.0.8078.79 tab on a Linux
cloud host with an AMD EPYC 9V74 CPU, five reported logical processors and
a four-CPU quota. The new engine used four workers. The input was 60 seconds
of deterministic stereo PCM at 48 kHz.

| Operation | PR #1 | Optimized | Speedup |
| --- | ---: | ---: | ---: |
| Analyze the entire recording | 4,689.9 ms | 70.8 ms | 66.2× |
| 250 ms box | 7,127.0 ms | 5.2 ms | 1,370.6× |
| 5 s box | 6,309.2 ms | 18.8 ms | 335.6× |
| Frequency band across 60 s | 7,735.3 ms | 251.0 ms | 30.8× |
| Analysis and both box edits | 18,349.6 ms | 91.6 ms | 200.3× |
| **Combined** | 27,865.8 ms | 365.7 ms | 76.2× |

Each row reports the median wall time across [ten trials](browser-trials.csv). Each version
received a ten-second warm-up signal first. The order of the two versions
alternated between trials. Both subtotals use medians of per-trial sums.
**Combined** includes analysis and all three edits. It can differ from the
sum of the four medians.

Timing varied with machine load. The optimized combined trials ranged from
114.6 to 751.3 ms, compared with 21.8 to 42.0 seconds for the reference.
The two box edits exceeded 100× individually. Initial analysis and editing
the full duration improved less because every window still needs processing.

Analysis starts with decoded audio and ends with the complete spectrogram
data. The edit timer covers the application gain command through publication
of playable PCM and updated display data in history. It includes scheduling,
worker messages, masks, synthesis, clipping and analysis. The harness checks
the edited samples and undoes each edit outside the timed region.

File reading, decoding, startup, React, GPU drawing, playback and export
are outside these timings. Performance depends on the recording, region size,
browser, CPU load and SIMD support. The speedups measured on this host do
not predict a specific phone's upload latency.

## Retained memory

| State | PR #1 | Optimized | Reduction factor |
| --- | ---: | ---: | ---: |
| Loaded | 230.29 MB | 34.58 MB | 6.7× |
| 250 ms box | 230.29 MB | 0.79 MB | 292.4× |
| 5 s box | 230.29 MB | 3.21 MB | 71.7× |
| Frequency band across 60 s | 230.29 MB | 35.44 MB | 6.5× |

Loaded is the size of the document's numeric buffers. The other rows show
the additional bytes retained by one undoable edit to that document. Shared
backing stores are counted once. The measurement includes PCM, display data
and the reference engine's retained complex arrays. It excludes the previous
PNG string, JS object overhead, transient buffers, the worker heap, graphics
memory and the playback copy. It is not peak process memory.

## Reproduce

From a checkout of the optimized version, use a separate worktree for the
reference. Install dependencies in both checkouts. The benchmark bundles
both implementations with Vite's production settings and serves only the
benchmark on localhost.

```sh
npm ci
git worktree add --detach ../xpectrum-reference 230342cc3154cb146d4b653966ea958a37b94c20
npm ci --prefix ../xpectrum-reference
npm run bench:dsp -- ../xpectrum-reference
```

Open the printed local URL with `?seconds=60&repeats=10` appended and keep the
tab in the foreground. The page displays the individual trials, warm-up,
medians, speed ratios and retained bytes. The reference can take several
minutes and use substantial memory. Use `npm run bench:dsp` without a second
checkout for the current version alone.

The three edits apply −6 dB to both channels. The boxes start at 32% of the
file and last 250 ms and five seconds. The third edit uses the Frequency tool
across the entire duration. All three span 18% to 65% of the Mel display height.

## Correctness checks

- `npm run test:dsp` compares the compiled module with the reference FFT,
  verifies gain across worker boundaries, checks clipping and short files,
  compares incremental output with full analysis, and exercises the shipped
  AudioWorklet with real page transfers and undo.
- `npm run test:watermark` checks signed fingerprints in both directions
  between the compact carrier band and full complex transforms.
- `npm run test:selection` checks selection geometry, view transformations and
  touch gesture calculations.
- Browser checks covered stereo and mono uploads, playback, undo, redo and
  WAV export in Chromium, WebKit and Firefox. Chromium additionally exercised
  all five tools, pinch and pan, a seven-minute recording, WebGL context loss,
  disabled workers, disabled WebAssembly, and detection after exporting and
  reopening a marked WAV. These were headless browser tests with simulated
  input. Physical phones were not used.

See the [engine notes](../dsp/README.md) for memory ownership and the Rust build.
