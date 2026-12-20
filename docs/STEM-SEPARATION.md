# Stem separation

Open an audio file or video soundtrack and choose **Edit → Stem separation**. Check the model size and any files saved by your browser, then click **Separate stems**. Your audio and all four estimates stay on the device.

| Mode | Model | Engine | First use | When to choose it |
| --- | ---: | ---: | ---: | --- |
| **Lite** | 188.4 kB | 32.5 kB | 220.9 kB | Quick estimates, limited bandwidth or less memory. Expect more bleed between parts. |
| **Fast** | 22.80 MB | 32.5 kB | 22.83 MB | More isolation at moderate CPU and memory cost. |
| **Detail** | 10.22 MB | 36.8 kB | 10.25 MB | Best isolation on our reference excerpts. Allow extra time and memory. |

Decimal sizes include compressed weights and engine, rounded after adding. Small worker and interface scripts are separate. Lite and Fast share the same engine. Their fallback engine for browsers without WebAssembly SIMD is 35.7 kB. Detail requires SIMD. Phones, touch-first devices and iPads reporting a desktop platform start with Lite. Lite is also the default when the browser reports at most two logical processors, at most 2 GB RAM, data saver, a 3G or slower connection, or a downlink of 4 Mbps or less. Other devices start with Fast. You can select any supported mode.

The progress bar shows **download** and **separation** as separate tasks. The former counts bytes, including any saved on this device. The panel shows speed and estimated time remaining on longer downloads. If bytes stop arriving, it names the pending file and counts down to the retry or timeout. Setup shows the current step and elapsed time. Separation reports the current section and estimates the time remaining once enough work has finished. Keep the tab in the foreground on mobile. You can cancel at any stage.

- **S** isolates a part. Solo more than one to hear a group. **M** silences a part even when soloed. The sliders cover −60 to +18 dB. Double-click or double-tap a slider to return it to 0 dB.
- **Preview** switches between the original and the balance you hear. **Apply mix** writes the balance, including solo and mute, to the active recording. **Undo** restores the previous edit.
- Under **Separate tabs**, pick any subset. **Open as tabs** creates independent recordings. **Include gain changes** applies each stem's slider gain. Extraction ignores solo and mute so a muted part can still be extracted. Open any new tab to edit, compare, meter or export it.
- **Clear separated stems** releases the estimates for this source. Existing tabs remain independent. The latest completed separation is associated with the source audio revision for this session. You can switch recordings during separation. Editing or closing the source cancels an unfinished job.

A stem is an estimate. Vocals may contain instruments, ambience can move between parts, and **Other** groups the remaining instruments and any reconstruction error. There is no individual guitar or piano output. Listen before applying large boosts. Solo levels can exceed full scale even when the original mix does not. Keep floating point for intermediate exports.

## Why these models

The project needs local processing, stereo signals, redistributable weights, practical first-use downloads and support across desktop browsers and Safari. Four sources give a consistent mixer across all three modes.

| Candidate | Browser trade-off | Decision |
| --- | --- | --- |
| Xpectrum Lite | A small recurrent network trained to estimate four time-varying masks. Runs directly at the source rate. | Default for mobile. The same gain, preview, tab and export controls work in all modes. |
| [Open-Unmix HQ](https://github.com/sigsep/open-unmix-pytorch) | Four independent magnitude predictors, moderate recurrent compute, variable frame count. Separate spectral reconstruction is needed. | Fast uses the [UMX-HQ ONNX exports](https://huggingface.co/MixDirective/open-unmix-umxhq-vocals-onnx) and an in-browser stereo Wiener update. |
| [SCNet](https://github.com/starrytong/SCNet) | Predicts complex spectrograms for all four parts. Better phase separation in the reference check. The larger intermediate activations put pressure on mobile memory. | Detail uses the [compact SCNet export](https://huggingface.co/audiojs/scnet) with a shorter time axis. [The authors address redistribution of converted weights](https://github.com/starrytong/SCNet/issues/35). |
| [Hybrid Transformer Demucs](https://github.com/facebookresearch/demucs) and [Demucs Web](https://github.com/timcsy/demucs-web) | Strong separation and additional model variants. The [browser checkpoint](https://huggingface.co/timcsy/demucs-web-onnx) and the hybrid time and frequency network require a larger download and working set. | Deferred for this mobile-first implementation. |
| [Spleeter](https://github.com/deezer/spleeter) | Includes four- and five-part models. Its reference path uses Python and TensorFlow. Shipping this would require another conversion and validation pipeline. | Deferred. |
| [Mel-Band RoFormer and other browser implementations](https://github.com/audiojs/neural/tree/main/packages/neural-separate) | Useful references for browser inference, complex STFTs and porting models. Some specialize in vocal isolation or dialogue and favor WebGPU. | Use local WebAssembly for all four parts without requiring WebGPU. |

See the [model credits](../public/models/NOTICES.txt) and [pinned revisions and source digests](../dsp/stem_models.py). The weight licenses are separate from the datasets used to assess them.

## Processing

Workers read overlapping segments on an absolute sample clock. All paths use extra frame margins, normalized overlap-add and complementary raised-cosine crossfades. Workers split overlapping audio and partial pages away from the full 16,384-sample editor pages. This lets the editor adopt complete pages directly without retaining duplicate crossfades or discarded margins. Only one section per worker is in flight.

**Lite** uses a sine window with 50% overlap, a 2,048-point FFT at 44.1 and 48 kHz and a power-of-two transform scaled to other rates. A complex transform packs mid and side information. The 112 bands retain fine bass resolution and grow wider in the treble. The model reads normalized log energy and relative side content. A bidirectional LSTM with 64 units per direction predicts masks through a dense layer with a skip connection. All four masks sum to one at each time and band. The band positions interpolate between FFT bins. A diagonal Wiener step in mid/side space refines the masks when there is useful stereo information. A pan check limits leakage into a quiet channel. The native-rate path skips the two rate conversions.

**Fast and Detail** use a Blackman-windowed sinc converter to reach 44.1 kHz and return to the original sample positions. Both use batched 4,096-sample WebAssembly transforms at 1,024-sample hops. The windows follow the models' training conventions, Hann for Fast and rectangular for Detail. Mono is duplicated for inference and folded back for output. A lower bound on normalization protects strongly out-of-phase material.

**Fast** uses the four UMX-HQ models. The runtime reads the original int8 matrices with per-column or per-gate-row scales using a generated offset table. It folds batch normalization into gains and biases once. The recurrent engine uses signed integer dot products with per-frame activation scaling. It processes eight time steps per block where the layer allows. A confidence-weighted stereo Wiener update refines the estimated magnitudes. The dot products use the available integer precision subject to a bound on accumulation for each weight matrix. Each bin reuses the storage of the mixture and four predicted magnitudes for three complex stereo estimates, avoiding a 42 MB intermediate array at 320 frames. Short tails use fewer frames.

**Detail** takes normalized rectangular-window complex spectra. The build script adjusts the shape constants to 192 frames. A factored 3 × 64 Fourier transform handles this shorter time axis. Surplus context at the end of a file is spread among overlapping sections so that the network can see different frames of the same passage without extra inference calls. Learned parameters stay intact. The dedicated WebAssembly engine gathers the tensors from the original compressed assets using an offline map of byte ranges and permutations. It processes one frequency slice at a time during convolution, keeps the three encoder skip connections, and batches eight sequences for each direction of the dual-path LSTMs. SCNet's four complex estimates are projected back onto the mixture before synthesis.

A common check preserves consistent stereo relationships such as mono, opposite polarity or a silent channel. Only three full-rate estimates are retained. **Other** equals the original minus vocals, bass and drums at the native sample rate. This keeps DC and frequencies outside the model bandwidth in the mix. With all gains at unity, playback and Apply can reuse the original samples exactly. A gain change mixes pages around the playhead on demand, then renders the whole result after the controls settle. It never requires a new model pass. Tabs share immutable audio pages, with copy-on-write edits, and are published together after all selected tabs are ready.

## Hosting and memory

- The app delivers models as content-hashed static files from its own Vercel deployment. **Separate stems** loads only the selected model. No inference function, proxy, database, Blob bucket or external model host is needed. Vercel still counts asset requests and data transfer under the project's plan.
- [Vercel cache headers](https://vercel.com/docs/caching/cache-control-headers) give fingerprinted assets a one-year immutable browser lifetime. The HTML can refresh on deploy. The Vite manifest stores each compressed file's size and digest. The byte counter works even when the server omits `Content-Length`. The build splits Detail's model into two files from one gzip stream.
- On HTTPS the loader verifies the size and SHA-256 digest before saving a model file to Cache Storage. It verifies saved files again before use. The ordinary HTTP cache still works when private browsing or storage permissions disable Cache Storage. The browser can evict either cache. Only model and engine bytes go into the separator cache.
- Each stalled transfer gets one independent retry after 12 seconds without new bytes. The second attempt can wait 20 seconds between updates. Downloads that finish successfully can be reused. Decompression has a portable fallback. Worker scripts load in parallel with the transfer. Each worker confirms its message handler is installed before receiving model bytes. A multi-worker startup failure triggers a one-core retry with the downloaded data. Startup and inference have separate deadlines. The processing watchdog resets when the worker reports a completed step. Fast counts the input transform, each of four networks and reconstruction. Detail reports 24 network operations plus reconstruction per section.
- Lite processes independent sections with up to three workers on touch devices and four on desktop. Detail caps those counts at two and three respectively. [Cross-origin isolation](https://vercel.com/docs/cdn-security/cross-origin-isolation) lets Fast share the input between up to four workers. Fast uses one worker when shared memory is unavailable. Devices reporting at most two logical processors or 2 GB RAM use one worker in all modes.
- Workers release their inference heaps on completion or cancellation. In our measurements a stereo Lite section at 48 kHz needed about 21 MB of WebAssembly memory per worker, and Detail needed about 129 MB. Browser, JavaScript, source and output storage are additional. Three minutes of stereo at 48 kHz still need about 207 MB for three full-rate float estimates. Long files may exceed a phone's memory. Use Lite and close unneeded recordings.

## Earlier mobile loading results

We compared the production build of commit [5aca7b3](https://github.com/XiaoTianFan/Xpectrum/commit/5aca7b3db31e6b1adcbcdd30e6c0c2897ce54b24) with the [initial Lite release](https://github.com/XiaoTianFan/Xpectrum/commit/2649bd2). The table above gives current download sizes. The following figures describe that earlier change to loading and caching. A Linux host with a four-core CPU quota ran headless WebKit 26.5 at a 390 × 844 touch viewport and Chromium 156 at 1280 × 860. These measurements do not represent physical iOS or Android hardware.

For the first-use test, the browser started with empty caches. A local server paced the model and engine together to 3 Mbps in 64 KiB chunks. JavaScript and the app shell were served locally with no added latency. Times start at the button click. Ready means all separation workers have initialized. The mixer time includes separation of an 8.5-second 44.1 kHz stereo recording. The values are medians of three runs.

| WebKit, cold start | Previous default, Fast | New mobile default, Lite |
| --- | ---: | ---: |
| Model and engine | 26,628,436 bytes | 217,779 bytes |
| Ready | 72.81 s | 0.63 s |
| Mixer visible | 75.54 s | 0.75 s |

That is a 122-fold reduction in bytes and about 115× faster startup under this bandwidth limit. For this clip, Lite took 0.74–0.78 s from the click to the mixer across the three runs. The smaller model trades some isolation for speed. The ratio will vary with network conditions, clip duration and caching.

For a second test we removed the throttle and used a 183-second, 48 kHz stereo recording. The table shows elapsed time until the mixer was visible. Fast timings are single runs with the same Open-Unmix weights on both versions. Lite timings are medians of three runs.

| Browser | Original Fast | Fast at 2649bd2 | Lite |
| --- | ---: | ---: | ---: |
| WebKit | 52.45 s | 17.91 s | 0.73 s |
| Chromium | 41.23 s | 12.99 s | 0.52 s |

## Checking delivery

To check the mobile loading path, serve the built site on HTTPS or localhost, clear site storage and HTTP caches, select a mode and start separation. Inspect the `.bin` responses in the network panel. Check that the total matches the size shown before starting, including when the server omits the length header. Clear the separated stems and repeat. If storage was allowed, the repeat should read the verified bytes from Cache Storage. Interrupt one response after a partial transfer to test the independent retry.

## Validation

We compared the outputs of the browser processing code with the corresponding isolated tracks from six 8.5-second excerpts of the compressed [MUSDB18 test set](https://sigsep.github.io/datasets/musdb.html). For each part we computed 10 log₁₀ of reference energy divided by squared error energy across both channels, without alignment or rescaling. The table gives means of per-excerpt ratios in dB. Higher indicates lower error. These short, active passages are a regression check. They cannot predict results on every recording or be compared directly to published full-song median SDR scores.

| Mode | Drums | Bass | Other | Vocals | Mean | Mean at [aa664a3](https://github.com/XiaoTianFan/Xpectrum/commit/aa664a3) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Lite | 5.087 | 2.854 | 1.981 | 4.488 | 3.60 | 3.30 |
| Fast | 6.379 | 5.034 | 2.658 | 7.176 | 5.31 | 5.12 |
| Detail | 9.750 | 8.244 | 4.961 | 10.277 | 8.31 | 8.15 |

The reference points were AM Contra *Heart Peripheral* at 62 s, Al James *Schoolboy Facination* at 32 s, Cristina Vane *So Easy* at 224 s, Little Chicago's Finest *My Own* at 256 s, Mu *Too Bright* at 208 s and Secretariat *Borderline* at 224 s.

We also checked 12 more 8.5-second stereo excerpts at 44.1 kHz with all parts active. The estimates improved **on average** in each mode. Individual tracks and stems can regress. These examples informed development, so treat them as regression fixtures. No music files are distributed here. The network weights are unchanged.

| Mode | Previous mean (dB) | New mean (dB) | Previous time | New time |
| --- | ---: | ---: | ---: | ---: |
| Lite | 2.69 | 3.11 | 38 ms | 53 ms |
| Fast | 4.88 | 4.97 | 961 ms | 896 ms |
| Detail | 7.63 | 7.85 | 15.68 s | 9.75 s |

Times are average elapsed per excerpt after loading the model, with one processing thread in Node on Linux. They exclude browser startup and download time. The additional spatial refinement in Lite has a small CPU cost. Detail benefits most from batched transforms, packed weights and the faster Fourier projection.

<details>
<summary>Additional MUSDB18 test excerpts</summary>

| Artist | Track | Start (s) |
| --- | --- | ---: |
| Arise | Run Run Run | 16 |
| Ben Carrigan | We'll Talk About It All Tonight | 40 |
| Carlos Gonzalez | A Place For Us | 40 |
| Forkupines | Semantics | 152 |
| Hollow Ground | Ill Fate | 72 |
| Lyndsey Ollard | Catching Up | 160 |
| PR | Happy Daze | 48 |
| Raft Monk | Tiring | 168 |
| Signe Jakobsen | What Have You Done To Me | 152 |
| The Mountaineering Club | Mallory | 208 |
| The Doppler Shift | Atrophy | 264 |
| Triviul feat. The Fiend | Widow | 144 |

</details>

Run the synthetic test with Node and npm. To reproduce a reference measurement, install FFmpeg and supply a local MUSDB18 file and starting time.

```sh
npm ci
npm run test:dsp
npm run test:stems
npm run test:stems -- "/path/to/AM Contra - Heart Peripheral.stem.mp4" 62
```

The harness uses the same compressed models, transforms, runtime, resampling, crossfades and mixer. It verifies reconstruction separately from isolation quality. To regenerate the checked-in assets, run the following commands with Python 3.12 in an isolated environment. This is unnecessary for normal builds or deployments.

```sh
python -m pip install onnx==1.24.0 numpy==2.5.5
python dsp/stem_models.py /path/to/model-cache
npm run test:stems
```

## Rebuilding Lite

The [source list](../public/models/LITE-SOURCES.tsv) credits 351 CC BY 4.0 recordings from the [FMA medium dataset](https://github.com/mdeff/fma). This list uses only excerpts where the catalog and embedded license tags agreed. Use the unmodified dataset archive. The scripts read only listed IDs. No recordings, teacher estimates or user data are packaged with the model.

Use the original Open-Unmix models from the cache above and the checked-in SCNet model. For each excerpt, the teachers estimate four parts. The training data contains band amplitudes from one Open-Unmix segment and two SCNet segments. Training recombines them with randomized levels, stereo width, spectral tilt, and source dropout. A weighted mask loss and a gradual increase in the share of SCNet estimates train the small network from scratch. After training, the packer captures the inputs to each layer on a fixed 70-example subset of the training list. Using a [GPTQ-style](https://arxiv.org/abs/2210.17323) error correction, it rounds columns in order of input energy and compensates for prior rounding in the remaining columns. The engine reads signed weights from −36 through +36 with one scale per output row. The trained matrices are compressed with gzip. No calibration or training takes place in a browser.

Run in a fresh working directory with FFmpeg on PATH. The reference build used Python 3.12, CPU PyTorch 2.8.0, NumPy 2.5.5 and ONNX Runtime 1.32.0. Training results may vary with platform and library versions. The checked-in weights are ready for normal builds.

```sh
repo=/path/to/Xpectrum
python -m pip install torch==2.8.0 --index-url https://download.pytorch.org/whl/cpu
python -m pip install numpy==2.5.5 onnxruntime==1.32.0
export OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1 MKL_NUM_THREADS=1
python "$repo/dsp/compact/features.py" /path/to/fma_medium /path/to/model-cache --jobs 2
python "$repo/dsp/compact/train.py"
cp lite.bin "$repo/src/lib/stems/weights/lite.bin"
cd "$repo"
npm run test:stems
```
