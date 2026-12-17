# Audio formats and metering

## Opening a file

Use **Choose file** or **Upload**. In iOS Safari, choose **Choose Files** and select the recording in Files. If the provider shows a cloud icon or the file is still unavailable, download a local copy in Files first. Both controls use an unfiltered file picker. This prevents a provider's MIME label from making an otherwise valid WAV unselectable. Xpectrum checks the selected bytes locally. No file is sent to a server.

| Input | Handling |
| --- | --- |
| Mono or stereo RIFF WAV, RF64 and BW64 | Direct PCM decoding for unsigned 8-bit and signed 16-, 24- and 32-bit samples, plus 32- and 64-bit IEEE float, including WAVE_FORMAT_EXTENSIBLE |
| Sample rates from 8 to 96 kHz for those WAVs | Preserve the original rate for editing, export, playback and metering |
| Other rates, other encodings and compressed formats | Use the browser decoder at 48 kHz. Availability varies by browser and operating system. MP3, AAC/M4A, FLAC and Ogg support can differ across devices. |
| More than two channels | Export a mono or stereo mix before opening it here. |

There is **no fixed app-level file-size or duration limit**. The device has to hold the decoded audio, the spectrogram, edits and display buffers. A stereo 48 kHz track needs about 22 MiB of float PCM per minute before the spectrogram, even if the compressed file is small. WAV reads use chunks of at most 1 MiB. Browser-decoded files may require a complete encoded copy and a complete decoded buffer. If the browser runs short of memory, try a shorter excerpt or a lower sample rate.

**Cancel** stops further reads or scheduled analysis. An in-flight platform decoder may have to finish before cancellation takes effect. A failed or cancelled import leaves the previous recording in place.

## Choosing an input

- **File playback.** Open a recording, press Play and switch between **Spectrogram** and **Metering**. File meters read the played samples including edits, before the listening volume control. Muting the player leaves measurements unchanged. Pause holds readings. Choose **Reset** to clear readings and history without moving the playhead.
- **Shared audio.** With no recording open, choose **Share audio**, select a tab or a screen and enable audio sharing in the browser prompt. If the browser shares only video, Xpectrum releases the stream and explains how to try again. A website cannot grant itself access to system playback. Browser, OS and selected source determine whether an audio track is offered. Desktop Chromium with a shared audio tab is a good starting point. iOS Safari cannot listen to audio from other apps.
- **Microphone.** Choose **Microphone** explicitly to analyze a connected input. The browser asks for permission. The app requests unprocessed audio when supported. Device processing, channel count and sample rate can still vary.

Use HTTPS or localhost. Click the **×** next to a file in Metering to return to live inputs. Save any edits first. The screen-sharing API requires a video track. Xpectrum disables that track and passes only audio into Web Audio. Live input is never routed back to the speakers, recorded in the editor, or uploaded. **Stop**, ending a share, leaving Metering, selecting a file or leaving the page releases the capture.

## Arranging meters

Drag a meter's title over another meter to reorder. Drag the bottom-right corner to resize. On a narrow phone, meters fill the width and resize vertically. Drag near the top or bottom to scroll. To use the keyboard, focus a title or resize handle and press an arrow key. Escape cancels an active drag.

Open **Configure** to toggle individual meters or show or hide all. **Restore defaults** resets visibility, order and sizes. The browser saves layout preferences locally, including separate sizes for phone, tablet and desktop widths. When browser storage is blocked, the layout still works for the current session. Audio and readings are never saved with it.

## Reading the instruments

Measurements start when Metering first receives audio. Use **Reset** and play from the beginning for a whole-file measurement. A different file, edit, live source or noncontiguous playback range starts a fresh measurement. Once opened, cumulative loudness and enabled peak measurements continue during playback in the editor. Scrolling graphs fill as new audio arrives.

| Meter | Reading |
| --- | --- |
| Levels | Dark bars show smoothed RMS. Lighter bars and numbers show sample peak in dBFS. Thin markers hold peaks before decaying. |
| VU | Rectified average with a 300 ms response, calibrated to 0 VU for a sine with a −18 dBFS peak. |
| Loudness | K-weighted momentary (400 ms), short-term (3 s) and gated integrated loudness in LUFS. The integrated calculation uses 100 ms hops, a −70 LUFS absolute gate and a relative gate 10 LU below the ungated average of accepted blocks. |
| Correlation | Normalized left/right cross-power. +1 is in phase, 0 is uncorrelated, and −1 is opposite polarity. |
| Frequency spectrum | Windowed log-frequency spectrum with a decaying peak trace. The upper bound is 20 kHz or half the sample rate, whichever is lower. |
| Stereo image | A mid/side vectorscope. Identical channels draw vertically and opposite polarity draws horizontally. |
| Stereo spread | Side power divided by total mid and side power in 30 logarithmic bands. Mono approaches 0, equal-power uncorrelated channels approach 0.5, and opposite polarity approaches 1. |
| Waveform | Per-channel minimum and maximum amplitudes over the most recent 3 seconds. |
| Loudness history | Momentary (light) and short-term (dark) LUFS. The axis expands from 5 to 60 seconds. |
| Live spectrogram | A 10-second scrolling history of spectral energy. Brighter colors indicate higher levels. |

Three more meters are available in **Configure**.

| Optional meter | Reading |
| --- | --- |
| True peak | Estimated intersample peaks using 4× interpolation with a 24-tap windowed sinc filter. The numbers hold each channel's maximum dBTP. |
| Stereo balance | The difference between right and left power divided by their sum, smoothed over 250 ms. |
| Dynamics | Loudness range (LU) from the gated 10th and 95th percentiles of short-term loudness, 400 ms crest factor (dB), and peak-to-loudness ratio (maximum true peak minus integrated loudness). LRA needs at least two qualifying 3-second readings. Enable this meter before resetting for a consistent session. |

These are monitoring estimates. For delivery against a broadcast specification, verify the final export with a certified meter.

## Browser performance

One analysis worker handles the enabled meters. One packed stereo FFT supplies the spectrum, spread and spectrogram. RMS, correlation and balance share power calculations. Histories use bounded rings and loudness gates use fixed histograms. Hiding all meters stops sending analysis blocks. If the browser blocks workers, the same calculations run locally on the page.

The playback worklet reports exact played sample ranges around 25 times per second. Files above 16 MiB of decoded PCM use a rolling playback window of at most 4 MiB for stereo. If a browser suspends the page longer than the available lookahead, playback may briefly stall until more samples arrive. Rapid file updates are represented by a pair of sample indices until the worker can catch up. Live input uses four reusable blocks. Excess live input can be dropped if the page is stalled.

Plots cache axes and scales, cap canvas backing resolution, skip offscreen draws and repaint loudness displays at their 100 ms update interval. The scrolling spectrogram writes new columns into a circular image. React does not re-render the dashboard on audio ticks.

Run `npm run test:audio` for import, analyzer, live-worklet, queue and layout checks. Run `npm run test:dsp` for the playback worklet, including long-file chunk boundaries, edits, starvation and final samples.
