# Console audio performance audit

This report compares the first Console release [8151bf4](https://github.com/XiaoTianFan/Xpectrum/commit/8151bf4b381c75f6436d6ca2b8faf2c0286b1cbf) with the revised recording, playback and metering paths. The largest gains came from eliminating work that scaled with session length or clip count. Physical monitoring latency still depends on the interface, driver, operating system, browser and buffer setting. See [Recording and Console](CONSOLE.md#check-latency-and-dropouts) for device setup and loopback measurement.

## What changes during use

- Console streams only the required samples through a phase-aligned rate converter. Large mixed-rate sessions can convert ahead in a bounded worker. If it falls behind, the worklet computes the same samples immediately. Range renders read the source windows plus filter margins and retain any earlier history needed by effects.
- Stop rewinds and suspends playback-only audio for up to 15 seconds. Replay uses the current mix. Leaving Console playback, changing media or I/O, or hiding the page via `pagehide` releases the graph. Microphone capture ends on Stop.
- The recorder publishes completed frames and builds the Editor spectrum in small batches during the take. The analysis worker, Console and Editor can read the same immutable samples on cross-origin isolated pages. Private copies keep editing and undo available on other hosts.
- Meters can receive samples directly from the audio thread. If a view stalls, display updates can be combined while measurements continue. Active controls send the changed parts of the mix immediately. Offscreen waveforms and meters avoid drawing work.

## Playback and interaction

Measured on Linux with an AMD EPYC 9V74, a four-core CPU quota, Node 24.22.3 and headless Chromium 156.0.8078.79. Both production builds used cross-origin isolation. Each trial opened a fresh tab with four concurrent 44.1 kHz mono clips, rendered at 48 kHz. A short pause after restoring the session allowed the UI to settle. Times below are medians in milliseconds, rounded. There were five trials per build for 15 and 240 seconds, three for 600 seconds, and two replays per trial.

| Duration per clip | Restore, before → after | First Play, before → after | Replay, before → after | Prepare range, before → after |
| --- | ---: | ---: | ---: | ---: |
| 15 s | 474 → 163 | 267 → 49.6 | 31 → 15.2 | 78 → 63.6 |
| 4 min | 887 → 710 | 2,163 → 42.4 | 2,245 → 14.6 | 2,304 → 53.6 |
| 10 min | 2,035 → 1,459 | 5,524 → 55.1 | 5,049 → 14.5 | 5,083 → 52.4 |

Restore starts at file selection and ends when all five mixer strips appear. After 400 ms, Play starts a new device. A second, silent worklet detects the first nonzero mixed sample and posts back to the page. Playback times include that message and exclude the speaker queue. Replay follows Stop and a 150 ms wait. Range preparation measures **Render and export** to the export dialog for 0.75 s near the end of the session, excluding encoding and disk I/O.

In the four-minute case the median fader input to audio message dispatch fell from 8.68 to 0.34 ms across 16 moves per trial. A separate Node stress test used 32 tracks, 16,384 clips and 65,536 automation points. Changing a fader, compiling the revision, cloning the message and updating the mixer took **37.13 → 0.074 ms** (about 504×). This measures the control path. The actual audio still runs once per render block.

| 32 stereo tracks, 128 frames at 48 kHz | Average block before → after | 99th percentile before → after |
| --- | ---: | ---: |
| Unity gain | 0.058 → 0.029 ms | 0.209 → 0.097 ms |
| EQ, compression, gain automation and reverb send | 0.471 → 0.226 ms | 1.764 → 0.419 ms |

These are medians of three process runs on same-rate audio. The effects mix now uses about 8.5% of the 2.67 ms block budget on average. The benchmark excludes device scheduling, browser overhead and other applications.

## Recording, Editor and Meters

For a simulated five-minute stereo take at 48 kHz, processing the entire spectrum at Stop took a median 71.2 ms. With background analysis up to date the remaining work took 0.52 ms. The median paired speedup was **140×** for shared pages and **88×** for private pages. Every spectral cell and peak matched a full rebuild. The benchmark gives each page time to finish. It moves computation into the take and measures just the analysis left at Stop. A busy machine can have more work pending. Neither take creation nor the UI transition is timed here.

Additional checks used generated audio and real browser audio nodes.

- A digital loopback included a known delay and one feedback quantum. Calibration measured 569, 914 and 1,801 frames at 44.1, 48 and 96 kHz respectively. After reopening the route, both overdub channels aligned sample for sample with the backing track. This checks placement independently of physical round-trip latency.
- A 900 ms main-thread stall during four seconds of playback previously delivered 142,608 of 176,400 frames to analysis. The direct meter path delivered all 176,400. A separate capture test compared both saved channels with an independent worklet while the UI stalled for 1.1 seconds.
- In a six-second, 32-track mixed-rate test with effects, all 576,000 output samples at 48 kHz and 1,152,000 at 96 kHz matched the float WAV. The 96 kHz comparison also passed when the read-ahead worker was terminated mid-playback.
- The virtual output reported 10–40 ms of underruns in three of seven short load checks. A bare browser oscillator on the same host reported 10 ms in two of six runs. Disabling read-ahead during the separate 96 kHz stress test produced 70 ms of reported gaps. Sample agreement upstream of the device does not guarantee uninterrupted speaker output. Check **Open → Audio I/O → Routing and timing** on the intended device. Some browsers do not expose output statistics.

## Conversion fidelity

Two-second sine probes at amplitude 0.85 exclude 100 ms at both ends. In the passband, subtract the best-fit gain times the ideal sine and measure the residual relative to that sine. For inputs above the output Nyquist frequency, measure all remaining output energy, including aliases. More negative values mean lower error. These measurements cover the digital converter only.

| Input → output | Probe | Metric | Previous converter | Streaming SIMD |
| --- | ---: | --- | ---: | ---: |
| 44.1 → 48 kHz | 18 kHz | Residual | −75.02 dB | −141.86 dB |
| 44.1 → 48 kHz | 20 kHz | Residual | −73.99 dB | −141.34 dB |
| 48 → 44.1 kHz | 23 kHz | Alias | −92.52 dB | −140.79 dB |
| 96 → 48 kHz | 18 kHz | Residual | −144.47 dB | −147.12 dB |

The 20 kHz tone changed in level by −0.000043 dB. All twelve probes stayed below −120 dB residual or alias, including nonstandard rate conversion. The scalar and accelerated outputs differed by less than 0.000001 full scale.

## Automation, instruments and stretched clips

The following measurements compare development builds of the expanded Console on one Linux host. The original release had no equivalent instrument or clip stretch engine.

- **Mixer**. With 32 stereo tracks, seven EQ bands, compression, delay, room, five automation curves per channel and a shared reverb send, a 128-frame block at 48 kHz took 0.661 ms on average and 1.885 ms at the 99th percentile. The time budget per block is 2.667 ms.
- **Instruments**. A 32-part synthesizer test with four-note chords, release tails, filter automation, EQ and compression improved from 1.148 to 0.920 ms on average. The 99th percentile dropped from 3.209 to 1.792 ms. Nine of 3,000 timed blocks still exceeded the budget, down from 44. These Node timings exclude the warm-up pass. They do not guarantee glitch-free live polyphony on a particular device. Reduce polyphony or print parts to audio if needed.
- **Timeline**. In a 66-lane project, rendering only visible automation graphs reduced the median time per zoom input from 163 to 30 ms in a 1366 × 768 Chromium window. Arrange went from 52 to 25 ms.

The stretch benchmark opens four 30-second mono clips at 44.1 kHz with different pin maps, then starts a 48 kHz transport 1.5 seconds after restore. Medians across three Chromium 156 trials are in milliseconds.

| Operation | Prepare on demand | Prepare in the background |
| --- | ---: | ---: |
| Restore session | 207.53 | 271.81 |
| Play to first nonzero worklet samples | 1,151.51 | 51.46 |
| Repeat playback | 13.22 | 13.18 |
| Range to export dialog | 55.83 | 70.97 |

Preparing clips early moves computation into the time before Play. Starting immediately, loading larger sessions or using a slower device can still leave work to complete. The measurements exclude output buffering and hardware latency. The background jobs share work with playback and export, use bounded concurrency and release unused workers.

## Reproduce

Use the same machine, browser and power settings for both builds. Install dependencies with `npm ci` and run `npm run build` in each checkout. Set `XPECTRUM_CHROMIUM` if the local Chromium executable is outside the standard locations. From the revised checkout run the following commands with `BASE` pointing to the built previous checkout.

```sh
npm run test:console
npm run test:console:browser
npm run test:audio
npm run test:dsp
npm run bench:console:conversion
SECONDS_PER_TAKE=300 npm run bench:console:recording
npm run bench:console
(cd "$BASE" && npm run bench:console)
npm run bench:console -- --studio
npm run bench:console -- --synth
npm run bench:console:browser -- --stretch
SETTLE_MS=0 npm run bench:console:browser -- --stretch
npm run bench:console:controls
XPECTRUM_BASE="$BASE" npm run bench:console:controls
SECONDS_PER_TRACK=240 TRIALS=5 npm run bench:console:browser
XPECTRUM_BASE="$BASE" SECONDS_PER_TRACK=240 TRIALS=5 npm run bench:console:browser
```

Vary `SECONDS_PER_TRACK` and `TRIALS` for the other durations. The scripts use synthetic audio, a virtual microphone and local HTTP servers. They require no access to personal recordings.
