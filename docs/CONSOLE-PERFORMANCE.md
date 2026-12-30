# Console audio performance audit

This report compares the first Console release [8151bf4](https://github.com/XiaoTianFan/Xpectrum/commit/8151bf4b381c75f6436d6ca2b8faf2c0286b1cbf) with the revised recording, playback and metering paths. The largest gains came from eliminating work that scaled with session length or clip count. Physical monitoring latency still depends on the interface, driver, operating system, browser and buffer setting. See [Recording and Console](CONSOLE.md#check-latency-and-dropouts) for device setup and loopback measurement.

## What changes during use

- Console streams only the required samples through a phase-aligned rate converter. Large mixed-rate sessions can convert ahead in a bounded worker. If it falls behind, the worklet computes the same samples immediately. Range renders read the source windows plus filter margins and retain any earlier history needed by effects.
- Pause and Stop silence the processor and leave the playback device ready for a quick replay. After 500 ms of inactivity the device suspends. If Play arrives during suspension it waits for the device to settle. Stop also rewinds and retains the graph for up to 15 seconds. Replay uses the current mix. Leaving Console playback, changing media or I/O, or hiding the page via `pagehide` releases the graph. Microphone capture ends on Stop.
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

## Live automation, track layout and MIDI edits

The following tests compare against the previous production build [423e11a](https://github.com/XiaoTianFan/Xpectrum/commit/423e11a060c3806bdeeac1f7b424711bce00bf35). They measure a particular edit workload. Playback latency, UI frame rate, bulk edits and mixdown have different costs.

### From one edit to a rendered block

The Node 24.22.3 probe times the immutable edit, session plan, revision, structured clone, receiver update and the next 128-frame mix at 48 kHz. It edits a future point or note on a playing track. MIDI tests edit velocity. In the chord test the target shares its onset with three other notes. Each row reports the median of five run medians, alternating build order. Each run excludes ten warm-up changes and measures 40 point edits or 30 note edits. Message sizes are UTF-8 JSON equivalents for comparison. They exclude PCM and protocol overhead.

| Edit | Prior ms | Current ms | Speedup | Prior → current revision bytes |
| --- | ---: | ---: | ---: | ---: |
| Gain, 128 points | 0.1406 | 0.0943 | 1.5× | 5,598 → 270 |
| Gain, 10,000 points | 5.6121 | 0.0675 | 83.1× | 437,487 → 258 |
| Gain, 50,000 points | 24.9908 | 0.2083 | 120.0× | 2,230,223 → 261 |
| EQ mid gain, 50,000 points | 29.5468 | 0.2907 | 101.6× | 2,230,225 → 263 |
| MIDI, 10,000 notes | 7.8056 | 0.2810 | 27.8× | 753,977 → 298 |
| MIDI, 50,000 notes | 42.0355 | 0.3478 | 120.9× | 3,857,536 → 304 |
| Chords, 50,000 notes | 42.9596 | 0.2856 | 150.4× | 3,850,182 → 523 |

For the 50,000-point gain edit, structured cloning alone took 20.52 ms before and 0.013 ms after. Small changes send only the changed span. Large selections transfer packed pairs of doubles. The processor can reuse its own retired buffers while the playing revision, session and undo history remain immutable. Moving all 50,000 points still requires visiting the whole selection. A separate fader test with 32 channels, 16,384 clips and 65,536 points went from 0.0793 to 0.0147 ms in the control path.

### During playback in Chromium

Four 20-second mono clips played at 48 kHz from 44.1 kHz sources in Chromium 156 at 1536 × 1024. The test holds a visible handle on a 50,000-point gain lane and dispatches a vertical move on each animation frame. A mutation observer times visible value changes after the first ten updates. Across three paired runs, median intervals fell from **31.74 to 16.86 ms** and the median 95th percentile fell from **53.60 to 30.31 ms**. This measures DOM updates. Browser compositing, physical input and hardware output latency are outside the probe.

The timeline keeps track headers and mixer titles available as drop targets while mounting heavy controls near the viewport. In a 66-lane project at 1366 × 768, the initial element count fell from 10,284 to 3,973. Moving a track changes the saved visual order without changing the audio graph. Displaying dense curves now retains each pixel's extrema, first and last points. Preparing the 50,000-point display list took 0.40 ms versus 0.27 ms previously. Selection and audio always use the underlying points.

### Audio checks

- On a constant 0.5 input at 48 kHz, a live automation change from unity to mute reduced the largest step from 0.5 to 0.00347. Pan and gain gave the same result. Polarity reversal fell from 1 to 0.00694. A three-millisecond transition starts at the last audible level. Tests also exercise rapid send changes, stopped transport, unaffected future points, seeks and identical results at different block sizes.
- On a fully wet automated 120.5-sample delay at 48 kHz with feedback off, level error at 12 kHz went from −3.0103 dB to +0.0004 dB. At 20 kHz it went from −11.7401 dB to −0.0062 dB. Tests check stereo timing, phase, ring buffer wraparound and the single-read integer path. The high-frequency result depends on the sample rate and delay.
- Fractional interpolation costs more CPU. The new delay benchmark isolates 32 simultaneous stereo delays with 58% feedback. For each run it discards 400 warm-up blocks, then measures 1,500 blocks of 128 frames. Across three paired runs, the median for a continuous sweep at 48 kHz went from 0.074 to 0.312 ms. Fixed delays of 21–28 ms at 44.1 kHz went from 0.042 to 0.271 ms. The earlier build rounded those fixed delays to the nearest sample. Integer taps at 48 kHz took about 0.042 ms on both builds.
- The block budget at 48 kHz is 2.67 ms. In one full 32-track stress run with seven EQ bands, compression, swept delays, rooms, five automation curves per track and a reverb send, the mean was 1.10 ms and the 99th percentile was 3.47 ms. 106 of 6,750 blocks exceeded the budget on this shared host. Results depend on the processor and scheduling. These figures cannot guarantee uninterrupted playback on a particular device.
- Rendering the same eight-channel example to 48 kHz float WAV after reordering strips and undoing a group change produced a byte-identical file to the earlier build. The example uses integer delay taps. Projects with fractional delays can sound different by design.

## Sampler, MIDI devices and dense synth parts

These measurements cover a separate set of sessions and machine loads. Compare within each row. An edit time, a render block and a browser paint measure different work.

| Probe | Baseline | With optimization |
| --- | ---: | ---: |
| Edit one note with recorded input, sequence, generated melody and chords, Node 24 median | 11.63 ms | 0.40 ms |
| Notes in that revision | 6,128 | 4 |
| Same payload, UTF-8 JSON equivalent | 468,243 bytes | 519 bytes |
| Edit one velocity in a 50,000-note sampler schedule, four banks or layer modes, Node median | 2.58–4.04 ms | 0.024–0.036 ms |
| Seek into 24 sustained sample voices with automated pitch and vibrato, Node median | 2.88 ms | 0.11 ms |
| Switch sampler pages above 4,096 timeline clips, Chromium median | 543 ms | 51 ms |

The first three rows use the same pattern benchmark against [34d478a](https://github.com/XiaoTianFan/Xpectrum/commit/34d478a08d74536d02462662d1b061a353402b53) and this revision, with 12,000 input notes. Unchanged generated notes retain their identity, so an edit can send just the changed voicing. The sampler schedule compares a full rebuild with an incremental change inside the renderer. It excludes UI editing and transport. Seeking compares the original and revised sampler during development, with 92 seconds of pitch history. The UI test measured the delay from changing tabs until the second animation frame before and after paging source lists and batching dense waveform drawing.

### Cost of playing dense instrument tracks

After 540 ms of inactivity, a worker can render complete dry synth parts if the estimated load is at least 20 voices and they fit in memory. Playback uses ready parts at the correct sample rate. It starts immediately with the live engine for unfinished parts. Repeating short loops can also reuse exact instrument audio after the first pass. The renderer budgets up to 32 MiB for the stereo samples. Faders, inserts, routing, sends and meters continue to run. Playing live notes or changing a sound interrupts reuse.

A browser worker ran the same mixer as the synth benchmark with 32 instruments, four notes per chord, overlapping releases, filter automation, EQ and compression. Each row covers 3,000 blocks of 128 frames at 48 kHz after warm-up. The reference generates every note live. The prepared column starts after the eligible parts have rendered. Both paths returned the same output checksum.

| Browser engine | Live median | Prepared median | Blocks above 2.67 ms, live → prepared |
| --- | ---: | ---: | ---: |
| Chromium | 2.41 ms | 0.97 ms | 1,093 → 43 |
| WebKit | 2.64 ms | 1.26 ms | 1,456 → 151 |
| Firefox | 4.02 ms | 1.60 ms | 2,571 → 214 |

These are renderer timings. The offline worker test excludes hardware latency, speaker buffering and initial preparation. Even the faster path can exceed a real-time deadline under this load. The Node benchmark prints the one-time preparation cost separately.

## Automation from Console controls and agents

The first two comparisons use the previous release [33f3296](https://github.com/XiaoTianFan/Xpectrum/commit/33f3296c8366276b2d66141e977b5b626869a617). Both builds received the same edit in alternating order. The figures are the medians of three process medians on Linux with Node 24.22.3. The first test times playback planning and the change sent to the processor. The second prepares display points and handles. Neither includes the device queue or drawing time.

| Work per edit | Previous (ms) | Updated (ms) |
| --- | ---: | ---: |
| Change a two-point gain lane over 50,000 one-shot sampler notes | 0.496 | 0.0066 |
| Pan a 490-second view of a 50,000-point lane at 2.4 pixels per second | 0.565 | 0.075 |

An edit to a fader reuses the unchanged sampler schedule and its duration. When panning, the display retains the extrema in each column. Dense active lanes repaint only the changed tiles plus adjacent joins. The rest of the desk only subscribes to state it draws.

The browser probe compares that same previous release with [d9f56c2](https://github.com/XiaoTianFan/Xpectrum/commit/d9f56c2) in Chromium 156 at 1536 × 1024. It plays four 20-second mono tracks, converting from 44.1 to 48 kHz. A drag moves a point in a 50,000-point gain curve once per animation frame. It measures the interval between changes to the visible readout after warmup. Lower values mean more frequent updates.

| Interval between drag updates | Previous (ms) | Updated (ms) |
| --- | ---: | ---: |
| Median | 35.16 | 25.76 |
| 95th percentile | 85.55 | 54.31 |

Each figure is the median of three paired runs with two trials per run. Browser load affects these timings. The three updated median intervals were 20.92, 27.39 and 25.76 ms. The browser tests also compare the pixels after a local edit, reopening the lane and undoing the edit, then simulate losing the canvas.

### Instrument automation

The previous release lacked these lane types. The following comparison uses [81d386c](https://github.com/XiaoTianFan/Xpectrum/commit/81d386cb5b28e7fff91906381b0c4665cc5ad1dd) from development as the baseline, with the same three-run method. The probe checks stereo samples for the kit, pitch signatures for the progression and the complete generated notes for Sparks.

| Work | Development build (ms) | Updated (ms) |
| --- | ---: | ---: |
| Render 128 frames at 48 kHz, 64 pads with gain and pan lanes of 2,048 points each | 0.0818 | 0.0172 |
| List controls for that kit | 0.276 | 0.0358 |
| Change the voicing center of eight seventh chords over 16 repeats | 3.48 | 1.58 |
| Change Sparks temperature, melody | 67.65 | 2.33 |
| Change Sparks temperature, bass | 10.43 | 0.737 |
| Change Sparks temperature, percussion | 49.20 | 7.30 |

The sampler follows the sounding pads. Sparks reuses the recorded prompt and repeated network inputs. Each Sparks case has 30,000 recorded notes, 64 steps and 32 repeats. Generation runs outside the audio thread.

### Local agent edits

Once the first Console request loads its module, further calls reuse it. A preview can share the live clip schedule without replacing it. Applying the edit validates the session once, before publishing. Merging a stroke only combines points inside its time span. Points at the exact same time are replaced and surrounding points keep their original values.

The offline probe uses Chromium 156 at 1420 × 940. It issues 70 serial `console_state` calls, then plays a looping stereo file with a 50,000-point gain curve. Each of 42 consecutive edits changes the same three points. The test checks that exactly three points went to the same running worklet each time. The edit timer starts at the page API call and stops immediately before sending the message. It excludes the render quantum, the gain ramp, device latency and any connection to an external agent.

| Warm operation in the page | Earlier median (ms) | Updated median (ms) | Earlier p95 (ms) | Updated p95 (ms) |
| --- | ---: | ---: | ---: | ---: |
| Read Console state | 0.325 | 0.030 | 1.18 | 0.13 |
| Send three changed gain points | 17.25 | 1.37 | 47.73 | 4.03 |

These figures compare [41f0042](https://github.com/XiaoTianFan/Xpectrum/commit/41f0042) with [aa8c245](https://github.com/XiaoTianFan/Xpectrum/commit/aa8c245), both development builds with Console tools. Each column gives the median of three runs in alternating order. Each run discards the first ten reads and six edits. The three updated median edit times were 1.37, 2.00 and 1.04 ms.

### Live output check

The offline agent browser test connects a probe to the running stereo worklet. It moves pan from the device menu, disables and resumes the curve, writes through the agent and undoes the change. The five transitions kept one processor alive. For the constant 0.125 input, the louder channel stayed above 0.11, each sample step stayed below 0.003 and the transitions took 2–5 ms. This checks continuity inside the browser. Measure hardware latency separately with loopback.

A second probe measures the output of a sustained 440 Hz sine. Through the local agent API it lowers synth level by 6 dB, raises a bell at 440 Hz by 6 dB, bypasses EQ and bends the note up a semitone. Each edit adds a point at zero during playback. In Chromium, WebKit and Firefox the processor stayed alive throughout, the level changes were within 0.02 dB of the targets and the final frequency was 466.16 Hz. At 44.1 kHz the largest sample step was at most 0.00913 for a signal peaking at 0.14342. Before preserving active EQ state, an edit to bypass had produced a step of 0.07178 in Chromium. Phase at the edit affects the size of the step.

When arming or clearing a lane, the EQ maps each matching section's two zero-input output samples between its direct form and integrator representations. A 30 Hz bell at Q 12 with 9 dB boost, driven by a sine at 48 kHz, produced a peak error 200.6 dB below the uninterrupted peak on activation and 191.1 dB below on removal. The test used double-precision samples. This is a numerical continuity check, independent of loudspeaker response.

Run both browser probes with `node --test --test-name-pattern='running stereo worklet|held synth voice' scripts/agent-console.test.mjs` after building. The [insert tests](../src/lib/console/rack.test.ts) also exercise interrupted ramps, future edits during a nonlinear sweep, removal of the last lane, stereo width and delay tap transitions.

## Real-time recording of automation

A gesture is timed against the Console audio processor. With shared memory, each audio block publishes its frame, loop count and transport revision. A seek invalidates old reports. Other browsers interpolate worklet reports against the audio context clock. Either path stays independent of redraws and follows transport jumps.

While a control is held, the two audio plans keep the underlying curve. A fader change sends a single held value. A short shared queue carries control changes to the next render block. Linked controls such as EQ frequency and gain travel together, so the mixer never sees half a drag. Larger edits and overflow use the message port, with ordering preserved across seeks, track reordering and device edits. The worklet never waits for a producer. A stationary value creates no additional points. The timeline reuses completed screen columns while preserving their first, last, lowest and highest points. It draws a dense original once, then moves the boundary between the saved and incoming curves. On release, the recorder merges just the played section with the saved envelope. The finished multitrack pass makes one history entry.

Run `npm run bench:console:rides` with Node 24. The test makes 960 fader changes over 24 stereo channels at 48 kHz, including four lanes with 50,000 points each. It checks the resulting mix plan against the saved curves. In a Linux run, updating and mixing 128 frames with these dense lanes took a median of 0.035 ms on the shared path and 0.040 ms using a structured clone. The first 80 changes are warmup. The same command also plots the last 400 changes of a simulated seven-minute gesture at 100 Hz. In one comparison the median for preparing its overview fell from 3.10 ms for a fresh copy and projection to 0.052 ms for the incremental path. These figures measure CPU time inside the test. They exclude input dispatch, thread scheduling, painting and the output device.

`scripts/console-rides.test.mjs` exercises mouse and simultaneous touch gestures, channel modes, shared undo, device windows and the live lane. `scripts/console-mixdown.test.mjs` checks samples in an exported WAV and a printed master when rendering directly from a pass. Clock, ring overflow, thinning error, loop, seek and archive tests are in the Console unit suite.

## Touch scrolling and variable tempo

The Console paints fixed canvas tiles in track or clip coordinates. Scrolling reveals those pixels directly. Crossing a 384 px boundary moves a larger virtual window that includes a margin on either side. The pointer and playhead still read the actual scroll position. A waveform that is already visible keeps the same canvas and source samples while the next tile is being painted.

Each immutable PCM page holds an index of 128-frame peak pairs and a whole-page pair. A small local WebAssembly SIMD kernel prepares that index independently of the audio worklet. The JavaScript fallback returns the same peaks. Partial groups are sampled directly, so even a single-sample transient survives at tile edges.

The touch test plays a six-minute fixture with a long recording, short cuts, MIDI and gain automation. It pans forward with touch events and back in smaller steps. In one Linux Chromium run, the forward movement covered 1,180 CSS pixels. The backing canvases moved **0 px relative to their clips**. All 35 observations contained the expected MIDI notes and waveform coverage. The greatest difference between a gain point and its calculated position was 0.016 px. The test also reads pixels from the waveforms to check for missing pulses or stray signal in the silent intervals while the transport runs. It does not measure device frame rate.

Live insert windows collect the maximum input, output and gain reduction between screen refreshes. The EQ and Resonator windows use the same pre/post spectrum analyzer. Only the open window requests those readings. The delay and reverb plots keep a bounded three-second history at the original reporting rate. Only the delay timing readout needs to follow a moving tempo.

The tempo test plays eight attacks through a ramp from 60 to 180 BPM, a hold and a step down to 90. It calculates the expected attack times independently from the integrated tempo, then finds the first crossing of 25% of the local peak in the rendered WAV. In a 48 kHz browser render the greatest absolute offsets were 0.05 ms in Rhythm, 0.06 ms in Tape and 1.19 ms in Music. The synthesizer's attack envelope reached this threshold about 1.69 ms after a note began, with less than one sample of variation. The test also checks that fixed audio keeps its original times.

An edit to a step preserves earlier prepared warps. Moving a ramp endpoint can change audio as far back as the preceding point. A shifted clip can reuse its prepared audio when the full interval has the same initial BPM and slope. Manual pins are factored back into the source timing before another tempo edit.

Run these checks against a production build with `node --test --test-concurrency=1 scripts/console-scroll.test.mjs scripts/console-tempo.test.mjs`.

## Longer scores and short clips

The [16:20 demo](DEMO.md) has 122 stretch edits. Four have neutral timing. With the earlier 48-entry cache, a cold Chromium open and first play of this arrangement asked workers for 183 renders. The cache now holds up to 512 entries within the same PCM byte budget. The same open and first play requested 118 renders, and a second play reused them. These are job counts. Preparation times depend on CPU load and the length and sample rate of each clip.

The cache indexes each edit by its source buffer and timing object. Playback reserves hits before starting any missing jobs, so a late clip already in memory survives a run of earlier misses. Idle preparation reserves at least half the budget for explicit edits. A separate fast path skips a muted send only after checking both sides of the current block, the next automation knot and any live transition.

Meter packets are independent of the speaker path. At ordinary session rates the pool can supply six seconds of packets during an interruption in recycling, for example while opening a scope on a busy tablet. Delivery starts with the first packet. The pool limits this reserve to 3 MiB while retaining at least two seconds at high sample rates.

Run the regression checks with `node --import tsx --test src/lib/console/{demo,timing,render,processor,resonator}.test.ts` and the browser checks with `node --test scripts/console-demo.test.mjs` after a production build.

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
npm run bench:console -- --synth --prepared
npm run bench:console -- --loops
npm run bench:console:patterns
npm run bench:console:sampler
XPECTRUM_BASE="$BASE" npm run bench:console:response
# For this comparison use a second checkout of 81d386c as LANE_BASE.
XPECTRUM_BASE="$LANE_BASE" npm run bench:console:lanes
npm run test:agent
# Set AGENT_BASE to a built checkout of 41f0042 for this comparison.
npm run bench:console:agent
XPECTRUM_BASE="$AGENT_BASE" npm run bench:console:agent
npm run bench:console:browser -- --stretch
SETTLE_MS=0 npm run bench:console:browser -- --stretch
npm run bench:console:automation
XPECTRUM_BASE="$BASE" npm run bench:console:automation
TRIALS=3 npm run bench:console:browser -- --automation
XPECTRUM_BASE="$BASE" TRIALS=3 npm run bench:console:browser -- --automation
npm run bench:console:controls
XPECTRUM_BASE="$BASE" npm run bench:console:controls
npm run bench:console:delay
XPECTRUM_BASE="$BASE" npm run bench:console:delay
SECONDS_PER_TRACK=240 TRIALS=5 npm run bench:console:browser
XPECTRUM_BASE="$BASE" SECONDS_PER_TRACK=240 TRIALS=5 npm run bench:console:browser
```

Vary `SECONDS_PER_TRACK` and `TRIALS` for the other durations. The scripts use synthetic audio, a virtual microphone and local HTTP servers. They require no access to personal recordings.
