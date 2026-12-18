# Dither for Xpectrum exports

Xpectrum applies dither at the last integer conversion for 16- and 24-bit WAV, AIFF and MOV. Edits, analysis and ordinary playback stay in floating point. The export dialog offers a synchronized audition of the actual PCM conversion.

## What the listener gains

Rounding to a finite sample grid can turn a quiet fade into steps, distortion or abrupt silence. Adding a very small random signal immediately before rounding makes the error behave more like a steady background hiss. The tradeoff matters most near silence, particularly at 16 bits. Dither cannot restore missing information, remove a recorded high-frequency line or repair clipping.

### A browser experiment

I converted a ten-second 997 Hz sine at −100 dBFS peak to 16-bit PCM. Its peak is only 0.328 of one output step. Both channels received the same sine.

| Conversion | Recovered tone amplitude as a share of input | Total error RMS in output steps | L/R error correlation |
| --- | ---: | ---: | ---: |
| Undithered rounding | 0% | 0.232 | 1.0000 |
| Flat triangular | 99.99% | 0.500 | −0.0016 |
| High-pass triangular | 100.23% | 0.500 | 0.0017 |

The current output was digital silence. It had the smallest RMS error because the entire tone was quieter than half a step. Dither preserved the tone statistically across many samples. The estimate is the projection of the converted samples onto the original tone divided by the input energy. Random noise accounts for deviations around 100%. This is a signal test. Audibility depends on the source, listening level, converter and headphones.

I also timed converting 30 seconds of stereo audio at 48 kHz, including packing the bytes. Each row gives medians in milliseconds from nine runs after three warmups. Test order rotated. Engines ran headless on the same Linux cloud machine.

| Engine | Original 16-bit WAV writer | Flat triangular prototype | High-pass prototype |
| --- | ---: | ---: | ---: |
| Chromium 156 | 77.9 ms | 85.5 ms | 87 ms |
| WebKit 26.5 | 124 ms | 315 ms | 293 ms |
| Firefox 153 | 142 ms | 87 ms | 75 ms |

Even the slowest prototype took about 1.1% of the clip duration. The prototypes use specialized stereo loops and the existing writer handles multiple formats. The differences include code structure and engine optimization. They do not isolate the cost of randomness or predict total export time. These measurements exclude resampling, encoding, file I/O and worker startup. Physical iPhone and iPad testing is still needed.

Reproduce the checks with `node --import tsx bench/dither.mjs`. For browsers, bundle [the same script](../bench/dither.mjs) with `node_modules/.bin/esbuild bench/dither.mjs --bundle --outfile=/tmp/dither.js` and run that script on a local test page. The harness checks channel error correlation, tone recovery, error RMS and byte equality for a preview beginning at frame 96,321.

## Export interaction

**Auto** chooses flat triangular dither unless Xpectrum can verify an unedited integer recording of equal or lower bit depth, unchanged sample rate, and no processing beyond copying channels or trimming whole samples. The decision follows the current edit history, including Undo. Edited, resampled, downmixed, M/S or spectrally isolated audio gets dither in Auto. **Off** preserves digital silence. **Triangular** forces TPDF even on silence. **High-pass triangular** shifts noise toward high frequencies. Use care at low sample rates or with bright headphone chains.

32-bit float WAV and MOV, 32-bit integer AIFF, MP3, AAC and Opus keep their existing conversion policies. The MP3 bridge uses Int16 before LAME. PCM dither settings do not affect that bridge. The MOV muxer receives packed PCM packets from the same writer used by WAV.

## Audition before saving

Choose the playhead or the last six seconds of the export. The loop uses the same range joins, region masks, channel mapping and resampling phase as the file, including disjoint and inverted selections. **Source** plays the signal immediately before rounding. **Export** decodes the actual packed integers. **Difference** subtracts Source from Export. Synchronized sources crossfade when switched. The optional +40 dB boost is hold-only and limited to ±0.25 in the monitor. Releasing, losing focus, stopping, changing modes or leaving the dialog removes it. Leave system volume at a safe level.

One random seed per dialog keeps the audition and final render aligned. Changing the render settings discards the old loop. The audition reports saturation within the excerpt. The completed render reports the integer saturation count over the entire file. These counts concern samples, not reconstructed intersample peaks. Dither can push samples very close to full scale over the limit. Leave headroom or export floating point.

## Implementation and quality checks

[Export rendering](../src/lib/export/render.ts) selects and mixes channels. The [encoder](../src/lib/export/encode.ts) resamples and calls the [PCM writer](../src/lib/export/pcm.ts) to fuse dither, rounding, clamping and packing into one loop. The writer allocates no additional full-length noise buffer.

For signed B-bit output, let S = 2^(B−1). Draw independent uniforms U and V in [0, 1). Compute `clamp(round(x * S + U - V), -S, S - 1)` in double precision before writing bytes. The dither spans two output steps peak to peak. Away from overload, ideal flat TPDF makes the first two moments of total error independent of the input. Its added noise alone is about 0.408 steps RMS. Total error including rounding is about 0.5 steps RMS, approximately −96.3 dBFS at 16 bits and −144.5 dBFS at 24 bits relative to a full-scale peak of 1. Avoid claiming complete statistical independence.

High-pass triangular uses U[n] − U[n−1]. It has a triangular marginal distribution and needs one new uniform per sample. Successive samples share a draw. This colors the noise and differs from feedback noise shaping. Defer aggressive shaped modes. Those need validated rate-specific filters, overload recovery, retained error state and a reliable way to reconstruct that state for arbitrary preview seeks. Rectangular noise is cheap but leaves signal-dependent noise power.

A counter-based generator mixes the absolute output frame with independently mixed channel and draw keys. The 32-bit counter covers the integer WAV and AIFF file size limits. High-pass can recover the previous random value directly. The same counter runs through every block and joined selection. See [the regression tests](../src/lib/dsp/dither.test.ts) for tone recovery, channel independence, noise level, seeking, overload, byte order, bypass, float passthrough and audition comparisons. Chromium and WebKit exports were also checked by demuxing MOV and comparing the stored audio to WAV byte for byte at 16, 24 and 32 bits.

## Sources

- [Wannamaker, Lipshitz, Vanderkooy and Wright, A Theory of Nonsubtractive Dither, IEEE Transactions on Signal Processing (2000)](https://doi.org/10.1109/78.823976) covers error moments and the limitations of nonsubtractive dither.
- [SoX manual, Dithering](https://manpages.debian.org/bookworm/sox/sox.1.en.html#Dithering) describes automatic TPDF and processing that changes effective precision.
- [Ableton Live 12, Rendering Options](https://www.ableton.com/en/live-manual/12/managing-files-and-sets/#rendering-options) describes triangular as a default, final-stage application and the high-frequency tradeoff of shaped modes.
- [FFmpeg resampler options](https://ffmpeg.org/ffmpeg-resampler.html) and the [SoX implementation](https://github.com/chirlu/sox/blob/master/src/dither.c) illustrate mode choices, rate-specific filters and fallback behavior.
