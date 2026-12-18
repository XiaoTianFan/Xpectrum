# Reading the music analysis

Open an audio file or a movie, switch to **Editor → Analysis** and choose **Run analysis**. All applicable measurements run together on the edited PCM of the active take. The recording stays in the browser. Listening volume, speed, solo, selection inversion and loop state do not affect measurements.

Use **Input** to choose stereo power, left, right, mid or side. Stereo combines the two channel powers so opposite polarities cannot cancel the signal. Mid is (L + R) / 2 and side is (L − R) / 2. Combined analysis traces appear on both channel panes. A single-channel analysis appears on its own pane.

## Reading time and frequency

The horizontal axis is always source time. Tap the editor or the detail lane to seek. Pinch to zoom. The frequency curves use the same Mel-scaled axis as the picture. Only pitch appears on the first run. Select several readings to compare them. Use **Hide all** to clear the traces and lane while keeping the results.

| Display | Interpretation |
| --- | --- |
| Green fundamental | Most salient harmonic family in each frame, shown in Hz with the nearest note at A4 = 440 Hz. Gaps indicate no confident candidate above the gate. |
| Crimson tempo | Local pulse estimate, using the BPM scale on the right. Each step spans roughly a quarter second. Gaps mark windows with weak evidence or no nearby attack. |
| Magenta centroid | Power-weighted mean frequency, a measure of spectral brightness. A change in brightness can occur while the note stays the same. |
| Purple roll-off | Frequency below which 85% of non-DC spectral power lies. |
| Dashed onset marks | Local peaks of positive spectral flux above an adaptive threshold. The arrows seek to neighboring attacks. Higher sensitivity admits weaker candidates. |
| Detail lane | One series or heatmap at a time. Move vertically over a heatmap to inspect one row. Higher bands, pitch classes or coefficient indices are at the top. |

The slider at the bottom changes only the waveform and spectrogram opacities. Vertical waveform positions show sample amplitude. Selections and frequency traces still use time and frequency coordinates. Switch to **Edit** to draw a selection while keeping analysis visible.

## Loudness

**LUFS-I** in the summary strip is the integrated loudness of the full edited recording for the chosen input. Expand **Track summary** to find **Integrated LUFS**. The analysis uses the same ITU-R BS.1770 K-weighting and channel power sum as Metering. The integrated calculation uses 400 ms blocks with 75% overlap, a −70 LUFS absolute gate and a relative gate 10 LU below the absolute-gated mean. The Setup gate does not affect LUFS.

Choose **Momentary LUFS** for the preceding 400 ms or **Short-term LUFS** for the preceding 3 seconds. Both detail lanes show the most recent complete window, updated every 100 ms. The initial stretch before a complete window and windows with zero energy are blank. A dash in the summary means no complete block passed the gate.

## What each group measures

- **Pitch & harmony** uses interpolated spectral peaks and the harmonic-family matcher from the live pitch meter. The pitch gate is in dBFS. Salience is the percentage of detected partial power explained by the fundamental and its harmonics. Inharmonicity is the power-weighted relative deviation from the nearest harmonic. Dissonance is a weighted estimate of sensory roughness across up to 12 prominent partials. Chroma folds peaks from 55 to 4400 Hz into 12 pitch classes, normalized within each frame. Chroma change compares the current pitch-class profile to the one about 100 ms earlier using cosine distance. A value near 1 indicates very little overlap. The key estimate correlates the accumulated chroma with the 24 Krumhansl–Kessler major and minor profiles. Tuning uses the circular mean deviation of peaks from equal temperament, expressed as an equivalent A4 in Hz.
- **Rhythm** measures the Euclidean norm of positive changes in spectral magnitude. Onset times are separated by at least 75 ms. The tempo estimator votes on neighboring attack intervals, considering up to four beats per interval within the selected **Tempo range** (48–210 BPM by default). At least four attacks are required. **Tempo window** sets the centered span of the local estimate and onset rate. Short windows follow changes faster and long windows smooth out irregular passages. Pulse strength compares local interval support to a regular beat on a 0–100% scale. The half-time and double-time values describe alternative pulse interpretations of the same estimate.
- **Dynamics** includes RMS and sample peak in dBFS, crest factor in dB and the percentage of adjacent samples that change sign. The summary uses each source sample once for RMS, peak and integrated mean-square energy. Dynamic complexity is the mean absolute deviation of active frames' RMS levels in dB. ZCR entropy is the Shannon entropy of a 32-bin zero-crossing histogram.
- **Spectrum** includes centroid, roll-off, power-weighted standard deviation in Hz, geometric-to-arithmetic power ratio (flatness), normalized power entropy, average peak-to-valley contrast in occupied octave bands and the count of local peaks within 30 dB of the strongest bin. Bass energy and brightness are the shares of spectral power below 250 Hz and at or above 1.5 kHz respectively.
- **Timbre** uses 24 triangular Mel filters from DC to Nyquist. A type-II orthonormal cosine transform of their log powers gives the first 13 Mel-frequency cepstral coefficients, including C0. The MFCC heatmap scales each row separately so higher coefficients remain visible.
- **Stereo** is available for stereo input. Side energy is the percentage of mid plus side power in the side channel. L/R correlation is the normalized dot product, from −1 for opposite polarity to +1 for identical signals. It displays zero when either channel is silent.

Silence has a −120 dBFS display floor. A dash indicates insufficient evidence for a track estimate. Key, fundamental and tempo are estimates. Chords and overlapping voices can switch the leading pitch, and syncopation or rubato can produce an ambiguous pulse. A track-wide key does not describe every modulation.

## Timing, files and caching

The analysis uses centered, zero-padded Hann windows near 46 ms, rounded to a power of two between 512 and 8192 samples. **Time step** sets the spacing between frames. Very long recordings use a larger step to keep the time series at or below 60,000 frames. The JSON settings include the actual hop in samples. A step above 120 ms disables the tempo estimate.

The processor sends bounded sample blocks to a local worker with enough overlap to avoid discontinuities at block boundaries. If module workers are unavailable it yields between short batches on the page. You can cancel a run and keep the preceding result.

Use **Download result** to choose one dataset and one or more formats. Multiple formats arrive in a single ZIP. A Web Worker prepares the files locally when supported.

- **Time series** starts with source time in seconds or milliseconds. Use **Visible** to select the current overlays and detail lane, **All** for every available feature or **None** to start a custom list. Each component has its own column. Onset markers use 1 for an attack and 0 elsewhere. Missing pitch, tempo and LUFS readings are blank in CSV and TSV, and null in JSON.
- **Track summary** saves the selected measurements as a two-column table or a JSON summary object.
- **Onset times** gives one timestamp per detected attack.

Time series and onset JSON store column labels in `columns` and values in `rows`. Optional JSON settings include source rate, duration in seconds, window and hop in samples, analysis options and Mel center frequencies when Mel bands are selected.

The latest completed run and visible traces belong to the active PCM version. Switching between open recordings reuses those results. An edit starts a fresh version and Undo restores the previous one. Closing a file releases its cache when the recording is no longer referenced. Reloading the page ends the session.
