# Stem separation

Open an audio file or the soundtrack of a video and choose **Edit → Stem separation**. Click **Separate stems** once. The first run downloads a model. The audio and all four estimates stay on your device.

- **Fast** uses Open-Unmix HQ. Start here for lower memory use, short previews and mobile devices.
- **Detail** uses SCNet. It took more processing time and gave better isolation in our small reference check. It also has a smaller download.
- **S** isolates a part. Solo more than one to hear a group. **M** silences a part even when soloed. The sliders cover −60 to +18 dB. Double-click or double-tap a slider to return it to 0 dB.
- **Preview** switches between the original and the balance you hear. **Apply mix** writes the balance, including solo and mute, to the active recording. **Undo** restores the previous edit.
- Under **Separate tabs**, pick any subset. **Open as tabs** creates independent recordings. **Include gain changes** applies each stem's slider gain. Extraction ignores solo and mute so a muted part can still be extracted. Open any new tab to edit, compare, meter or export it.
- **Clear separated stems** releases the estimates for this source. Existing tabs remain independent. The latest completed separation is associated with the source audio revision for this session. You can switch recordings during separation. Editing or closing the source cancels an unfinished job.

A stem is an estimate. Vocals may contain instruments, ambience can move between parts, and **Other** groups the remaining instruments and any reconstruction error. There is no individual guitar or piano output. Listen before applying large boosts. Solo levels can exceed full scale even when the original mix does not. Keep floating point for intermediate exports.

## Why these models

The project needs local processing, stereo signals, redistributable weights, practical first-use downloads and support across desktop browsers and Safari. Four sources give a consistent mixer in either mode.

| Candidate | Browser trade-off | Decision |
| --- | --- | --- |
| [Open-Unmix HQ](https://github.com/sigsep/open-unmix-pytorch) | Four independent magnitude predictors, moderate recurrent compute, variable frame count. Separate spectral reconstruction is needed. | Fast uses the [UMX-HQ ONNX exports](https://huggingface.co/MixDirective/open-unmix-umxhq-vocals-onnx) and an in-browser stereo Wiener update. |
| [SCNet](https://github.com/starrytong/SCNet) | Predicts complex spectrograms for all four parts. Better phase separation in the reference check. The larger intermediate activations put pressure on mobile memory. | Detail uses the [compact SCNet export](https://huggingface.co/audiojs/scnet) with a shorter time axis. [The authors address redistribution of converted weights](https://github.com/starrytong/SCNet/issues/35). |
| [Hybrid Transformer Demucs](https://github.com/facebookresearch/demucs) and [Demucs Web](https://github.com/timcsy/demucs-web) | Strong separation and additional model variants. The [browser checkpoint](https://huggingface.co/timcsy/demucs-web-onnx) and the hybrid time and frequency network require a larger download and working set. | Deferred for this mobile-first implementation. |
| [Spleeter](https://github.com/deezer/spleeter) | Includes four- and five-part models. Its reference path uses Python and TensorFlow. Shipping this would require another conversion and validation pipeline. | Deferred. |
| [Mel-Band RoFormer and other browser implementations](https://github.com/audiojs/neural/tree/main/packages/neural-separate) | Useful references for browser inference, complex STFTs and porting models. Some specialize in vocal isolation or dialogue and favor WebGPU. | Chose a common WASM SIMD backend for all four parts. |

See the [model and runtime credits](../public/models/NOTICES.txt) and [pinned revisions and source digests](../dsp/stem_models.py). The weight licenses are separate from the datasets used to assess them.

## Processing

The worker reads overlapping source segments on an absolute sample clock. A bandlimited converter changes the model input to 44.1 kHz and returns the predictions to their original sample positions. Both networks use a 4,096-sample transform at a 1,024-sample hop. UMX-HQ takes Hann-windowed stereo magnitudes. SCNet takes normalized rectangular-window complex spectra. Mono is duplicated for inference and folded back for output. Instability on strongly out-of-phase stereo has a lower bound on the normalization scale. Fully silent segments bypass the networks.

The UMX-HQ weight matrices use int8 storage with per-column or per-gate-row scales. The graph expands them to floating point at load. A stereo covariance estimate followed by a regularized Wiener update refines the masks. For SCNet the build script regenerates the time-axis Fourier matrices and shape constants at 192 frames instead of 476. Learned parameters stay intact. SCNet's four complex estimates are projected back onto the mixture before synthesis. Both paths use normalized overlap-add, extra frame margins and raised-cosine crossfades.

Only three full-rate estimates are retained. **Other** equals the original minus vocals, bass and drums at the native sample rate. This keeps DC and frequencies outside the model bandwidth in the mix. With all gains at unity, playback and Apply can reuse the original samples exactly. A gain change mixes pages around the playhead on demand, then renders the whole result after the controls settle. It never requires a new model pass. Tabs share immutable audio pages, with copy-on-write edits, and are published together after all selected tabs are ready.

## Hosting and memory

- The app delivers models as content-hashed static files from its own Vercel deployment. **Separate stems** loads only the selected model. No inference function, proxy, database, Blob bucket or external model host is needed. Vercel still counts asset requests and data transfer under the project's plan.
- The compressed Fast weights total 22.80 MB. Detail is a 10.22 MB gzip stream split into two files. The compressed [ONNX Runtime Web](https://onnxruntime.ai/docs/tutorials/web/) WASM shared by both modes adds 3.83 MB on first use. Small worker and runtime scripts add about 0.09 MB before HTTP compression.
- [Vercel cache headers](https://vercel.com/docs/caching/cache-control-headers) give fingerprinted assets a one-year immutable browser lifetime. The HTML can refresh on deploy. An unchanged model keeps its URL across UI changes. Browsers can evict cached data at any time. During validation, Chromium reran separation offline after a successful first separation and clearing the stem estimates.
- [Cross-origin isolation](https://vercel.com/docs/cdn-security/cross-origin-isolation) enables shared-memory WASM in supporting browsers. The worker uses up to three CPU threads with a core reserved for playback where possible. Without isolation or after a threaded startup failure it uses a single thread. Static mirrors should also send the correct JavaScript MIME type for the external ORT module.
- The model sessions are reused across segments. Terminating the worker on completion or cancellation releases the inference heap. Three full-rate float estimates for three minutes of stereo at 48 kHz require about 207 MB in addition to the source, model, spectra, tabs and history. Long files may exceed a phone's memory. Use Fast and close unneeded recordings.
- In a single-thread Node/WASM test on the development host, shortening SCNet cut peak process RSS from about 1,487 MiB to 810 MiB. On an 8.5-second excerpt in headless Chromium, Detail took about 25 seconds with one thread and 12 seconds with three. Device, browser, CPU load, file length and cache state all matter.

## Validation

We compared 32-bit float WAV stem exports from the editor with the corresponding isolated tracks from six 8.5-second excerpts of the compressed [MUSDB18 test set](https://sigsep.github.io/datasets/musdb.html). For each part we computed 10 log₁₀ of reference energy divided by squared error energy across both channels, without alignment or rescaling. The table gives means of per-excerpt ratios in dB. Higher indicates lower error. These short, active passages are a regression check. They cannot predict results on every recording or be compared directly to published full-song median SDR scores.

| Mode | Drums | Bass | Other | Vocals | Mean |
| --- | ---: | ---: | ---: | ---: | ---: |
| Fast | 6.11 | 4.42 | 2.53 | 7.04 | 5.03 |
| Detail | 9.60 | 8.13 | 4.88 | 9.99 | 8.15 |

The reference points were AM Contra *Heart Peripheral* at 62 s, Al James *Schoolboy Facination* at 32 s, Cristina Vane *So Easy* at 224 s, Little Chicago's Finest *My Own* at 256 s, Mu *Too Bright* at 208 s and Secretariat *Borderline* at 224 s. No music files are distributed here.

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
