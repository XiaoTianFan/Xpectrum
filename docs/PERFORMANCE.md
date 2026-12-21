# Browser performance

For the 24 editor tools, see [whole-track processing and benchmarks](WHOLE-TRACK.md).

The largest speedup is in editing a small region of a long recording. The
previous gain command copied the complex spectrum for the full document,
resynthesized both channels, and rendered a new spectrogram and PNG after
every edit. The new command analyzes the affected windows, applies the
spectral change, and replaces only overlapping PCM pages and display tiles.
A full-track frequency selection can reuse a single column of gain weights.

## First open and Play

On page load, the app starts the bounded spectrogram worker pool and compiles
one shared WebAssembly module. The small playback processor is included with
the app. In the **Play** gesture the browser registers it while resuming
the output context. Rapid pauses reuse the same registration.
A same-origin script is available if the browser blocks blob modules. Neither
startup nor file import acquires a microphone or opens the output device.
The video and M4A readers load during idle time. Stem models and export codecs
stay on demand.

For mono and stereo PCM or floating-point WAV, the pool now decodes each tile
and calculates its spectrum in one pass. Reads start only when a worker has
capacity, with at most two jobs per worker. A tile reads three extra hops for
the analysis windows. Only its own audio enters history, including the final
partial hop at the end of the file. Multichannel originals still have their
own downmix, channel peak index and optional discrete export.

These are cold-page medians in milliseconds from five fresh browser contexts
per file, before and after the startup change. The baseline is `42526b6`.
The phones were simulated with a 393 × 768 touch viewport on Linux, using
WebKit 26.5 and Chromium 156. Each same-origin server request waited 150 ms.
The page had 780 ms after first rendering to prepare, with external fonts
disabled. The test set the file input directly, with no extra time spent in
a file picker. **Open** runs from the change event to the enabled Play button.
**Play** runs from the click to posting the play command to the worklet.
**Position** runs from the click to its first reported cursor position. Both
exclude downstream hardware latency. Pairs are before → after.

| Browser | Stereo file | Open, ms | Play, ms | Position, ms |
| --- | --- | ---: | ---: | ---: |
| WebKit | 6 s WAV, 16-bit | 233 → 99 | 198 → 41 | 243 → 86 |
| WebKit | 185 s WAV, 24-bit | 539 → 314 | 193 → 46 | 237 → 101 |
| WebKit | 6 s MP3 | 237 → 112 | 185 → 33 | 226 → 83 |
| WebKit | 6 s MOV, AAC | 442 → 272 | 177 → 32 | 224 → 89 |
| Chromium | 6 s WAV, 16-bit | 253 → 62 | 202 → 27 | 236 → 65 |
| Chromium | 185 s WAV, 24-bit | 417 → 332 | 174 → 26 | 203 → 46 |
| Chromium | 6 s MP3 | 297 → 76 | 178 → 27 | 209 → 51 |
| Chromium | 6 s MOV, AAC | 346 → 123 | 195 → 33 | 227 → 64 |

To repeat on a local build, install Python Playwright and its browsers,
run `npm run build`, then run
`python bench/startup.py --dist dist --engine webkit file.wav`.
The script plays the supplied material. Set a safe volume before running.
Use `--engine chromium` to compare and `--delay-ms 0` for a local network
baseline. The benchmark opens a fresh tab and browser context per trial
within one browser process. The first Chromium run with a cold virtual
audio device took 2,041 ms before and 1,330 ms after to report position,
well above either median. Browser and OS startup can still dominate.

After warm-up, these files needed no further app downloads on Open or Play.
A user who opens a file immediately may still wait for an in-flight request.
Cloud file providers, device wake-up and actual iOS audio routing can add
latency. The older release `aa664a3` also fetched the processor on the first
Play. The measurements isolate avoidable waits, without establishing that
one specific earlier release caused a slowdown.

## Measurements

The reference is [the merge of PR #1](https://github.com/XiaoTianFan/Xpectrum/commit/230342cc3154cb146d4b653966ea958a37b94c20).
Both versions ran in one headless Chromium 156.0.8078.79 tab on a Linux
cloud host with an AMD EPYC 9V74 CPU, five reported logical processors and
a four-CPU quota. The new engine used four workers. The input was 60 seconds
of deterministic stereo PCM at 48 kHz.

| Operation | PR #1 | Optimized | Speedup |
| --- | ---: | ---: | ---: |
| Analyze the entire recording | 3,809.45 ms | 55.25 ms | 68.9× |
| 250 ms box | 7,284.50 ms | 7.25 ms | 1,004.8× |
| 5 s box | 7,069.60 ms | 25.05 ms | 282.2× |
| Frequency band across 60 s | 7,502.20 ms | 192.00 ms | 39.1× |
| Analysis and both box edits | 17,897.90 ms | 101.20 ms | 176.9× |
| **Combined** | 25,896.80 ms | 334.35 ms | 77.5× |

Each row reports the median wall time across [twelve trials](browser-trials.csv). Each version
received a ten-second warm-up signal first. The order of the two versions
alternated between trials. Both subtotals use medians of per-trial sums.
**Combined** includes analysis and all three edits. It can differ from the
sum of the four medians.

Timing varied with machine load. The optimized combined trials ranged from
97.4 to 1,310.8 ms, compared with 22.8 to 29.9 seconds for the reference.
Box edits benefit the most because processing is limited to the selected
windows and their immediate neighbors. Full-duration edits still require
analysis and synthesis across every window.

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

Open the printed local URL with `?seconds=60&repeats=12` appended and keep the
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
  AudioWorklet with real page transfers and undo. The worker queue test
  simulates out-of-order replies and a crash with two outstanding blocks.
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
