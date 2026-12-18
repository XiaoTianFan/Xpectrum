# Dither for Xpectrum exports

**Proposal for review.** Start with automatic flat triangular dither for final 16-bit and 24-bit integer PCM, a manual override, and a short export audition. Keep all edits, analysis, meters and ordinary playback in floating point. This document and the isolated benchmark leave the current export path unchanged.

## What the listener gains

Rounding to a finite sample grid can turn a quiet fade into steps, distortion or abrupt silence. Adding a very small random signal immediately before rounding makes the error behave more like a steady background hiss. The tradeoff matters most near silence, particularly at 16 bits. Dither cannot restore missing information, remove a recorded high-frequency line or repair clipping.

### A browser experiment

I converted a ten-second 997 Hz sine at −100 dBFS peak to 16-bit PCM. Its peak is only 0.328 of one output step. Both channels received the same sine.

| Conversion | Recovered tone amplitude as a share of input | Total error RMS in output steps | L/R error correlation |
| --- | ---: | ---: | ---: |
| Current rounding | 0% | 0.232 | 1.0000 |
| Flat triangular | 99.99% | 0.500 | −0.0016 |
| High-pass triangular | 100.23% | 0.500 | 0.0017 |

The current output was digital silence. It had the smallest RMS error because the entire tone was quieter than half a step. Dither preserved the tone statistically across many samples. The estimate is the projection of the converted samples onto the original tone divided by the input energy. Random noise accounts for deviations around 100%. This is a signal test. Audibility depends on the source, listening level, converter and headphones.

I also timed converting 30 seconds of stereo audio at 48 kHz, including packing the bytes. Each row gives medians in milliseconds from nine runs after three warmups. Test order rotated. Engines ran headless on the same Linux cloud machine.

| Engine | Existing 16-bit WAV writer | Flat triangular prototype | High-pass prototype |
| --- | ---: | ---: | ---: |
| Chromium 156 | 77.9 ms | 85.5 ms | 87 ms |
| WebKit 26.5 | 124 ms | 315 ms | 293 ms |
| Firefox 153 | 142 ms | 87 ms | 75 ms |

Even the slowest prototype took about 1.1% of the clip duration. The prototypes use specialized stereo loops and the existing writer handles multiple formats. The differences include code structure and engine optimization. They do not isolate the cost of randomness or predict total export time. These measurements exclude resampling, encoding, file I/O and worker startup. Physical iPhone and iPad testing is still needed.

Reproduce the checks with `node --import tsx bench/dither.mjs`. For browsers, bundle [the same script](../bench/dither.mjs) with `node_modules/.bin/esbuild bench/dither.mjs --bundle --outfile=/tmp/dither.js` and run that script on a local test page. The harness checks channel error correlation, tone recovery, error RMS and byte equality for a preview beginning at frame 96,321.

## Export interaction

Place **Dither** immediately under **Bit depth** in Export. Show the effective choice and a short reason, for example **Auto · Triangular** with “Converting edited audio to 16-bit PCM.” Changing rate, channel mix, selection or bit depth updates this choice. Keep the default per export. A forced choice should never silently follow a user into a different format.

| Choice | Behavior |
| --- | --- |
| **Auto** | Use flat triangular when converting to 16-bit or 24-bit integer PCM and there is new precision to discard. Bypass when provenance proves the samples already fit the target grid. |
| **Off** | Use current rounding. Keep available for exact comparisons and files with a required digital black noise floor. |
| **Triangular** | Force standard flat TPDF, including on silence. Show a hint if the source already fits. |
| **High-pass triangular** | Optional advanced choice after listening tests. Shift more noise to high frequencies. Use particular care at low output rates and with bright headphone chains. |

Exact bypass requires an unprocessed integer path of equal or lower bit depth at the same sample rate. Copying a channel or trimming whole samples can preserve it. Gain, resampling, fades, M/S mixing, downmixing, spectral isolation and other DSP generally invalidate it. Record this provenance with the audio history and restore it on Undo. Source bit depth alone is insufficient. Avoid a separate scan of the recording.

- **WAV and AIFF** can share the integer writer for 16 and 24 bits. Keep 32-bit float WAV and MOV free of dither. Leave 32-bit integer AIFF on its existing path initially. Its grid is much finer than the relative precision of the Float32 editor at ordinary levels, and very quiet values can still round.
- **MOV PCM** needs a verified path to the final integer codes. The [movie exporter](../src/lib/export/movie.ts) currently sends planar float samples to Mediabunny. Inspect the exact scaling and rounding at the encoder, or provide already packed PCM packets. Compare demuxed PCM to WAV sample by sample before enabling the control here.
- **MP3, AAC and Opus** should have no user-facing PCM dither option. [The current MP3 bridge](../src/lib/export/encode.ts) rounds to Int16 before LAME. Test float input support or a float-capable encoder separately. If an integer bridge is required, compare dither at that single boundary in decoded-file listening tests. Avoid adding noise both before and inside an encoder.

### Audition before saving

1. Put **Audition** next to the dither setting. Render a short loop around the playhead in the chosen export range, initially six seconds. Offer a jump to the last six seconds for fades. Use output time so disjoint ranges, region masks and inverted selections sound as they will in the file.
2. Offer **Source**, **Export** and **Difference**. Source is the post-edit, channel-mapped, resampled signal immediately before quantization. Export decodes the actual packed integers. Difference subtracts Source from Export at the target rate. It contains rounding error and any added noise.
3. Keep the cursor aligned and crossfade switches briefly. Default to unity. Allow a clearly marked, bounded boost only while holding a button in Difference, with a monitor safety limiter. Release, blur, stop, mode change and modal close all remove the boost before returning to normal playback. Keep headphone safety independent of the file gain. Never encourage turning up the system volume to hear the noise.
4. Use one seed for this export session, with independent streams per channel. Retain it across preview changes and the final render. Regenerate only for a new export session. Cancel stale renders and cache only a bounded preview keyed by audio revision, render settings, seed and output interval. No change enters Undo history.
5. Show predicted overload before integer conversion. Warn on saturation. Preserve the user's gain and loudness target. Leave room for dither excursions when mastering hot signals. Offer float WAV for further processing.

## Implementation and quality checks

Apply dither once at the last conversion to integer codes. The [range and channel renderer](../src/lib/export/render.ts) feeds the [encoder](../src/lib/export/encode.ts), which resamples before [PCM packing](../src/lib/export/pcm.ts). Add the dither decision to the encoder job, initialize its state once, then fuse noise generation, rounding, clamping and packing inside the worker or equivalent fallback. Do not allocate a second track-length buffer. Keep the existing fast bypass.

For signed B-bit output, let S = 2^(B−1). Draw independent uniforms U and V in [0, 1). Compute `clamp(round(x * S + U - V), -S, S - 1)` in double precision before writing bytes. The dither spans two output steps peak to peak. Away from overload, ideal flat TPDF makes the first two moments of total error independent of the input. Its added noise alone is about 0.408 steps RMS. Total error including rounding is about 0.5 steps RMS, approximately −96.3 dBFS at 16 bits and −144.5 dBFS at 24 bits relative to a full-scale peak of 1. Avoid claiming complete statistical independence.

For the high-pass experiment use U[n] − U[n−1]. It has a triangular marginal distribution and needs one new uniform per sample. Successive samples share a draw. This colors the noise and differs from feedback noise shaping. Defer aggressive shaped modes. Those need validated rate-specific filters, overload recovery, retained error state and a reliable way to reconstruct that state for arbitrary preview seeks. Rectangular noise is cheap but leaves signal-dependent noise power.

Use a tested, seekable random generator indexed by absolute output frame, stream and channel. The fixed 32-bit hash keys in the benchmark are for short test signals. Production should separate the stream and frame counters, account for long files, and check for collisions and repeated sequences. Avoid per-sample calls to the system RNG. Carry the frame count across blocks and joined selections. For high-pass, seek back one random value. Measure a specialized JS loop against a WASM SIMD variant on real hardware before taking on a second implementation.

Before shipping, check independent channels, silence, tiny fades, DC, overload, tones, 16/24-bit byte order, true peaks after resampling, exact bypass and float passthrough. Compare output across chunk sizes, worker and fallback, range joins, preview seeks and MOV demux. Include listening tests through the iOS headphone and interface routes. Keep high-pass optional until its spectrum and device behavior have been verified.

## Sources

- [Wannamaker, Lipshitz, Vanderkooy and Wright, A Theory of Nonsubtractive Dither, IEEE Transactions on Signal Processing (2000)](https://doi.org/10.1109/78.823976) covers error moments and the limitations of nonsubtractive dither.
- [SoX manual, Dithering](https://manpages.debian.org/bookworm/sox/sox.1.en.html#Dithering) describes automatic TPDF and processing that changes effective precision.
- [Ableton Live 12, Rendering Options](https://www.ableton.com/en/live-manual/12/managing-files-and-sets/#rendering-options) describes triangular as a default, final-stage application and the high-frequency tradeoff of shaped modes.
- [FFmpeg resampler options](https://ffmpeg.org/ffmpeg-resampler.html) and the [SoX implementation](https://github.com/chirlu/sox/blob/master/src/dither.c) illustrate mode choices, rate-specific filters and fallback behavior.
