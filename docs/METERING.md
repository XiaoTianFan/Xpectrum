# Audio formats and metering

## Opening a file

Use **Open or record → Open files** or **Open → Open files**. With a recording loaded, choose **Open another → Open files** to add files. In iOS Safari, choose **Choose Files** to browse Files or **Photo Library** for a video if the browser offers it. If the provider shows a cloud icon or the file is still unavailable, download a local copy in Files first. These menus use an unfiltered file picker. This prevents a provider's MIME label from making an otherwise valid WAV unselectable. Xpectrum checks the selected bytes locally. No file is sent to a server.

| Input | Handling |
| --- | --- |
| RIFF WAV, RF64 and BW64 with 1–8 channels | Direct PCM decoding for unsigned 8-bit and signed 16-, 24- and 32-bit samples, plus 32- and 64-bit IEEE float, including WAVE_FORMAT_EXTENSIBLE |
| Sample rates from 8 to 96 kHz for those WAVs | Preserve the original rate for editing, export, playback and metering |
| MOV, MP4, M4V, 3GP and QuickTime | Extract audio such as AAC or PCM from phone, tablet and desktop recordings. HEVC or H.264 support affects the picture independently. |
| WebM, MKV, Ogg video | Extract audio such as Opus, Vorbis, FLAC or AAC, subject to browser support. |
| AVI and OpenDML AVI | Extract PCM or MP3 audio from desktop and camera recordings. |
| MPEG transport streams including TS, MTS and M2TS | Read local camera files with compatible audio such as AAC. Streaming playlists are unsupported. |
| Other rates, encodings and compressed audio | Use the browser decoder at 48 kHz. MP3, M4A, FLAC and Ogg support can differ across devices. |
| More than two channels | Up to eight decoded channels are mixed to stereo for editing, playback, analysis and export. Editor keeps a separate peak display for each source channel. |

Xpectrum reads local video containers on demand and opens the primary audio track or the first playable alternative. **Audio track** appears above both views for recordings with multiple tracks. Switch it to analyze another soundtrack. Each track opens separately with its own playback position and a fresh edit history. Export your edits before switching. Tracks with missing audio, unsupported codecs or copy protection may require a different recording or audio export.

In Editor comparisons, only the active recording supplies sound. The floating picture and the other meter layers follow the same cursor silently, including when a loop skips gaps. The picture may take a few frames to catch up after a jump, especially with high-resolution video or widely spaced keyframes.

Xpectrum usually uses a muted inline player. For loops that reach the end of a movie, it prefers to decode frames directly with WebCodecs so the browser's end-of-playback handling cannot interrupt the loop. It keeps up to eight small previews of loop entry points to show while the decoder seeks. If one method fails, it tries the other. It can also read Motion JPEG frames from AVI. Some devices can analyze the audio without displaying the picture. For wider picture compatibility, use H.264 in MP4. [**Export**](../README.md#exporting-audio-and-video) saves the edited soundtrack separately or embeds it in a new MP4, MOV or WebM. When you choose a selection, Xpectrum applies the same cuts to the picture. The original movie stays intact.

The direct path keeps the decoded sample rate from 8 to 96 kHz and reads samples into pages. When the browser lacks a direct decoder, Xpectrum tries to repackage the selected audio for the browser’s offline decoder. It can also try the original file with the system decoder for a single track. No microphone or screen capture is needed.

There is **no fixed app-level file-size or duration limit**. The device has to hold the decoded audio, the spectrogram, edits and display buffers. A stereo 48 kHz track needs about 22 MiB of float PCM per minute before the spectrogram, even if the compressed file is small. WAV reads use chunks of at most 1 MiB. Browser-decoded files may require a complete encoded copy and a complete decoded buffer. If the browser runs short of memory, try a shorter excerpt or a lower sample rate.

**Cancel** stops further reads or scheduled analysis. An in-flight platform decoder may have to finish before cancellation takes effect. Cancelling a group keeps the previously open recordings. If only some files fail, Xpectrum opens the successful ones and reports the skipped files.

## Choosing an input

- **Console mix.** Switch from [Console](CONSOLE.md) to **Meters** to inspect Master or another channel during playback. While recording you can choose a dry armed input even with monitoring off. This reuses the open device. Return to Console to keep mixing.
- **File playback.** Open a recording, press Play and switch between **Editor** and **Meters**. The [Editor meter](../README.md#matching-playback-levels) follows playback gain. The meters in this view read the played samples including edits, before the listening volume control. Muting the player leaves measurements unchanged. With [Solo or Invert](../README.md#listening-to-a-selection) enabled, the active layer measures the sound you are auditioning. Reference layers follow the same time intervals with their own audio. Pause holds readings. With [Loop](../README.md#looping-a-selection) on, the meters follow the selected ranges, skip gaps and keep accumulating readings across repeats. Choose **Reset** to clear readings and history without moving the playhead.
- **Shared audio.** With no recording open, choose **Share audio**, select a tab or a screen and enable audio sharing in the browser prompt. If the browser shares only video, Xpectrum releases the stream and explains how to try again. A website cannot grant itself access to system playback. Browser, OS and selected source determine whether an audio track is offered. Desktop Chromium with a shared audio tab is a good starting point. iOS Safari cannot listen to audio from other apps.
- **Microphone.** Choose **Microphone** explicitly to analyze a connected input. The browser asks for permission. The app requests unprocessed audio when supported. Device processing, channel count and sample rate can still vary.

Use HTTPS or localhost. Click **×** next to a file in Meters to close it. Standalone live metering becomes available when you close the last recording. You can record alongside loaded files from **Open another → Record audio**. Save any edits first. The screen-sharing API requires a video track. Xpectrum disables that track and passes only audio into Web Audio. Live input is never routed back to the speakers, recorded in the editor, or uploaded. **Stop**, ending a share, leaving Meters, selecting a file or leaving the page releases the capture.

### Playback on phones and tablets

The first tap on **Play** in either view requests the browser’s [media playback category](https://developer.mozilla.org/en-US/docs/Web/API/AudioSession/type) before opening the output. File playback uses one output and needs no microphone permission. Switching views keeps that output and the same listening volume. Pause and the end of the recording suspend it and release the category. Pressing **Play** requests it again.

During live input the system may use a separate communications volume. Selecting a file stops capture, even if the permission prompt is still open. The browser and OS decide which speaker or headphones to use. Browsers without the Audio Session API use their default routing. If you turned the volume up to compensate for quiet output, lower the device volume before pressing **Play** again.

## Comparing meters

[Open two or more recordings](../README.md#comparing-recordings). Under **Listen**, select the recording to hear. Under **Overlay**, add or remove other takes to measure alongside it. Each letter uses the same color across all meters. The audible file is always included. Overlapping plots use transparency, and numeric readings use separate labels. The frequency probe gives the values at the same frequency on each layer. A track that has ended stops contributing readings.

By default Xpectrum aligns the files by elapsed seconds. With [time alignment](../README.md#matching-time) enabled, overlays follow the chosen offsets and local stretches on a shared clock. Each layer reads the corresponding samples at its own rate and keeps independent filter state. Changing which files are in the group starts a new comparison. Switching the audible file within that group at the same point preserves accumulated measurements. Resetting one meter clears its layers together.

When the sample rates and loop boundaries match, the playback worklet takes the next frame from the newly selected file. This prevents a switch from repeating the time between screen updates. At different rates the browser may pause briefly while it reopens the audio output at the new file’s native rate. Choose **Match → Time alignment** to correct different lead-ins before comparison.

Pause holds the current readings. Change the overlay group or scrub while paused to preview up to three seconds ending at the cursor. With a loop, the preview follows at most one pass through the selected intervals. **Preview** shows the window length. Playback starts a fresh measurement after a preview.

At **1×**, the worklet plays the edited samples directly. Other speeds use waveform similarity overlap-add with a shared timing adjustment across channels for **Preserve pitch**, or band-limited resampling for a corresponding pitch change. Time stretching can affect transients. Use **1×** for critical listening. Measurements always describe the source at the cursor, independent of listening speed and volume.

## Freezing and comparing readings

Press **Freeze** between **Reset** and **Configure** to hold the displays while audio and measurement continue. You can inspect a plot, scroll the grid or resize a card. Press **Frozen** to catch up to the current readings. Resetting a frozen card clears that card until you resume. The toolbar’s **Reset** clears all measurements and releases the freeze. Switching views or sources also releases it.

Open a meter’s sliders and enable **Cumulative mode** to compare its current reading with the session value marked **Avg**. A dashed line or marker shows the accumulated measurement. Each overlaid recording keeps its own history. Reset a meter to start measuring a new passage.

- **Frequency spectrum** averages power over time before conversion to dB. **Peak trace** remains independent. Both traces can be shown together.
- **Stereo spread**, **Correlation** and **Stereo balance** use accumulated channel energy and cross-power. The frequency probe includes the session value for spread, spectrum and multi-band correlation.
- **Stereo image** shows the RMS distance from the center for each direction. **Levels** shows session RMS and **VU** shows the average rectified signal at the chosen calibration.

True peak already holds a maximum. Loudness and dynamics have program measurements. The waveform, pitch, live spectrogram and loudness history retain their time-based displays.

## Arranging meters

Drag a meter’s title to move it. A blue striped outline marks its destination and shows the position number. The other cards move to their proposed locations before you release. Drag near the top or bottom to scroll. Escape cancels a drag.

To stack two meters beside a tall meter, drag the title of **Loudness** into the lower half of the **Dynamics** chart. Release when the striped preview says **Stack below Dynamics**. The column shares the row height with **Stereo spread**. Drop on the upper half to stack above. Add further meters the same way. A column grows if the meters would otherwise be too short to read.

Drag an upper card’s lower-right corner to move the divider. The bottom card’s corner resizes the column. Width changes apply to the entire stack. To move a card back out, drop its title on another title or the side edge of a chart. Stacks are saved separately for wide, medium and narrow layouts.

Drag the lower-right corner to change width and height. The badge shows the card’s dimensions in pixels. Green guides mark nearby matching sizes and edges. Hold Alt to bypass snapping. Automatic neighbors fill spare space and wrap onto another row. On phones, shrink a card far enough to fit another beside it when space permits.

With a keyboard, focus the title and use the arrow keys to reorder or detach a meter. Shift and the up or down arrow stack it with the previous or next meter. Focus the resize handle and use the arrows for eight-pixel adjustments or Shift and arrows for one pixel.

Tall cards stack the VU dials and turn Levels and True peak into vertical bars. Stereo spread places low frequencies at the bottom and mirrors the same side-energy value on both sides of the center line. A wider card restores the horizontal layout.

Open **Configure** to toggle individual meters or show or hide all. **Restore defaults** resets visibility, order and sizes. The browser saves layout preferences locally, including separate sizes for phone, tablet and desktop widths. When browser storage is blocked, the layout still works for the current session. Audio and readings are never saved with it.

## Customizing one meter

Every meter has two controls in its upper-right corner.

- **Sliders** open the settings for that meter. Choose **Apply** to save them in this browser. **Cancel**, Escape and the close button leave the old settings in place. Blue sliders indicate custom settings.
- **Reset** (the circular arrow) clears that meter's readings, including held peaks or history. It keeps your choices, playback position and live connection. While playing, a new measurement starts with incoming samples. While paused, the cleared meter waits for audio.

Choose **Defaults** and **Apply** inside a meter's settings to restore only its factory choices. The toolbar's **Reset** clears readings for all meters. **Configure → Restore defaults** restores the layout, leaving per-meter settings alone.

Changing the channel matrix, waveform duration, frequency bands or spectrum analysis range, scale or smoothing starts fresh data for that plot. Changes to presentation, such as the loudness target, stereo image mode or spectrogram palette, can redraw a paused reading.

Tap or hover over the frequency spectrum, stereo spread or multi-band correlation to inspect a reading. With a keyboard, focus a plot and use Left or Right, or Up and Down on a vertical plot. Hold Shift to move ten points. Home and End move to the extremes. Escape hides the readout.

## Reading the instruments

Measurements begin when Meters first receives audio. To measure a whole recording, enable the desired meters, start at the beginning and choose the toolbar's **Reset**. A new file, edit, live source or noncontiguous playback range starts a fresh measurement. Once opened, enabled loudness, dynamics, true peak and cumulative measurements continue during playback in the editor. Scrolling graphs fill as new audio arrives.

| Meter | Settings and interpretation |
| --- | --- |
| Levels | Left/right or mid/side. Show peak, RMS or both. Choose the RMS response and reference, peak hold and decay, and dBFS floor. Dark bars show RMS. A full-scale sine reads −3.01 dBFS RMS with the digital peak reference, or 0 dBFS with the sine reference. |
| VU | Left/right or mid/side. The reference sets the sine peak that reads 0 VU (default −18 dBFS). The rectified average reaches 99% of its target in the selected time (default 300 ms). The numeric reading continues above the +3 VU end of the dial. |
| Loudness | Choose an integrated, momentary (400 ms) or short-term (3 s) main reading, a response time and a standard or target. See below for gate and reference details. |
| Correlation | Full-band or 3, 6, 10, 15 or 30 logarithmic bands, each from −1 to +1. Blue indicates positive correlation and orange indicates negative correlation. Bands without enough signal in either channel stay blank. Response sets the averaging time for power and cross-power. |
| Frequency spectrum | Logarithmic, linear or Mel frequency axis, low and high limits, level floor, time averaging, smoothing and peak trace. Smoothing averages power across 1/24 to 1 octave. With smoothing off, each display bin uses the strongest FFT bin in its range. |
| Pitch | Follow note names, octaves, frequencies and chord symbols on a scrolling staff. Choose single-note or chord detection, noise gate, voice limit, A4 reference, accidentals, clef, history and response. |
| Stereo image | A mid/side vectorscope, L/R Lissajous plot or polar envelope with automatic or fixed display gain. Select points, line or both for the first two modes. Mono is vertical in the vectorscope, a rising diagonal in L/R and centered in polar mode. |
| Stereo spread | Bars or a line, adjustable band count and averaging time. Side power divided by total mid and side power approaches 0 for mono, 0.5 for uncorrelated signals of equal power, and 1 for opposite polarity. |
| Waveform | Stacked channels, a two-color overlay or a mirrored peak envelope. Choose left/right or mid/side, 1–10 seconds and display gain. |
| Loudness history | Show momentary (light), short-term (dark) or both. Choose a fixed time window up to 60 seconds and a level floor, or let the axes expand automatically. Resetting this graph leaves the loudness meter's integrated measurement intact. |
| Live spectrogram | Display the last 5, 10, 20 or 30 seconds. Choose a level floor and blue, heat or grayscale colors. It always uses a full-range logarithmic scale independent of the spectrum meter. |

For stereo files, mid = (L + R) / 2 and side = (L − R) / 2. A centered mono signal therefore keeps its amplitude on the mid channel. Mono files show a single channel. The default frequency displays stop at 20 kHz or half the sample rate, whichever is lower. For a closer look at high-frequency noise, open **Frequency spectrum** settings and try **Linear**, **12000 Hz** low, **Full · Nyquist** high, **−120 dBFS** floor and **Smoothing → Off**. Each trace stops at its own Nyquist frequency. A source with no data in the chosen range shows no trace there. Opening it alone restores the available range. All gain and calibration settings here affect the meters only.

### Pitch and staff notation

Open **Meters** and look for **Pitch** after the frequency spectrum. Start file playback or choose a live input. The staff shows the current notes in blue on the right. Earlier groups move to the left in gray. Stacked notes sound together. **Staff history** keeps up to three or six recent changes as space permits, or just the current group. The spacing shows the order of changes. It does not measure rhythm or note duration.

- **Single note** follows the most prominent estimated fundamental. The tuner shows the nearest note and octave, frequency in Hz and distance from that note in cents. Zero is in tune. A negative value is flat and a positive value is sharp. A semitone spans 100 cents.
- **Chords** estimates simultaneous notes. Set the voice limit from two to six. Recognized groups get a chord symbol. **C/E** means C major with E in the bass. If a group has no matching chord, the meter still shows the individual notes.
- **A4 reference** defaults to 440 Hz with twelve-tone equal temperament. **Accidentals** can follow the detected chord or use sharps or flats throughout. For example, the same frequency can appear as C♯4 or D♭4. **Clef** can follow the visible range or stay on treble, bass or the grand staff. These settings also update paused readings.
- **Noise gate** sets the minimum tone level for detecting a note. It starts at −54 dBFS and works with every response speed, in both Single note and Chords modes.
- **Response** trades speed for stability. Choose Fast to catch quick changes or Steady to reduce flicker from short transients. **Reset** clears pitch tracking and staff history without changing playback or other meters.

Pitch estimates use harmonic groups and stereo balance to distinguish voices. The search covers roughly 25 Hz to 4.5 kHz, limited by the source sample rate. A single instrument or a clear chord works best. Overlapping harmonics, unisons, doubled octaves, noise and dense arrangements can hide a note or suggest an extra one. The meter does not separate instruments into audio tracks or transcribe a full score.

#### Keeping background hum off the staff

1. Open the sliders on **Pitch**. Play a section with only the background noise, or leave the live input on while you stop playing.
2. Watch **Strongest tone** for a few seconds. This shows the strongest tonal peak before the gate, measured against digital full scale (dBFS). **No tonal signal** means the detector found no clear peak.
3. Move **Noise gate** a few dB above the background. For a hum near −42 dBFS, try −36 dBFS. The preview should read **Below gate** between notes and **Gate open** when you play. Choose **Apply**.
4. If soft notes disappear, move the slider left toward −78 dBFS. If the hum still registers, move it right toward −6 dBFS. Switch the gate off to bypass it. Your threshold stays saved for next time.

Pitch checks each candidate note separately using the louder channel. A loud note can clear the gate while a quiet hum stays off the staff. A weak fundamental can still be recognized from its louder harmonics. Changing the gate clears Pitch and its history, so resume playback for a fresh reading if paused. The gate leaves playback, exports and the other meters unchanged.

### Loudness references

The default BS.1770 reading uses K-weighted energy in 400 ms blocks with 100 ms hops. It applies a −70 LUFS absolute gate and a relative gate 10 LU below the mean of blocks above the absolute gate. The legacy BS.1770-1 option averages K-weighted energy over the session, including quiet passages and silence. The response control smooths the energy of the two rolling readouts only. It leaves integration, loudness history and dynamics unchanged.

EBU R128 (−23 LUFS), ATSC A/85 (−24 LKFS), streaming (−14 LUFS) and custom targets use the gated program measurement. Select absolute values or LU relative to the target. For example, −18 LUFS reads +5 LU against a −23 LUFS target. These presets set reference levels. Streaming services vary and the ATSC preset does not isolate dialogue.

### Optional meters

Enable these with the toolbar's **Configure** button.

| Meter | Settings and interpretation |
| --- | --- |
| True peak | Current or maximum estimated intersample level in dBTP, warning threshold and decay. A 24-tap windowed sinc filter estimates peaks with 4× interpolation. |
| Stereo balance | Channel power difference as a percentage of total power or as a dB difference, with adjustable response. The display names the louder channel. |
| Dynamics | Emphasize loudness range, crest factor or peak-to-loudness ratio. Adjust the crest window from 100 ms to 3 s. Loudness range is the gated 10th to 95th percentile span of 3 s readings. PLR is maximum true peak minus integrated loudness, both measured since the Dynamics meter started. |

These are monitoring estimates. For delivery against a broadcast specification, verify the final export with a certified meter.

## Browser performance

One analysis worker handles the enabled meters. One packed stereo FFT supplies the spectrum, pitch, band correlation, spread and spectrogram. Pitch uses the unsmoothed bins independently of the spectrum controls. It checks up to 48 peaks and keeps at most six voices and six previous groups. Hiding Pitch skips that work. RMS, correlation and balance share power calculations. Loudness, history, true peak and dynamics share filters when their sessions start together. Resetting one separates its session without disturbing the others. Settings travel to the worker only when changed or starting a session. Histories use bounded rings and loudness gates use fixed histograms. Hiding all meters stops sending analysis blocks. If the browser blocks workers, the same calculations run locally on the page.

The playback worklet reports exact played sample ranges around 25 times per second. Files above 16 MiB of decoded PCM use a rolling playback window of at most 4 MiB for stereo. If a browser suspends the page longer than the available lookahead, playback may briefly stall until more samples arrive. Rapid file updates are represented by a pair of sample indices until the worker can catch up. Live input uses four reusable blocks. Excess live input can be dropped if the page is stalled.

Plots cache axes and scales, cap canvas backing resolution, skip offscreen draws and repaint loudness displays at their 100 ms update interval. Pitch repaints only when the displayed reading or staff changes. The scrolling spectrogram writes new columns into a circular image. React does not re-render the dashboard on audio ticks.

Run `npm run test:audio` for import, audio session, analyzer, live-worklet, queue and layout checks. Run `npm run test:dsp` for the playback worklet, including long-file chunk boundaries, edits, starvation and final samples.
