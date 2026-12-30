# Media to sound

**A picture can be a score for a new sound, or a stencil for an existing one.** Xpectrum uses the same instrument for images, video frames and text. It turns a source into playable audio or a time-varying filter in the Editor. All processing happens locally. It needs no inference service, language model download or microphone permission.

## Start with one comparison

Open **Open → Media to sound**. The mountain image is ready to play. Try these three readings without changing the file.

1. **Spectral scan** maps horizontal position to time, height to frequency and brightness to amplitude. The sky sounds high and the valleys sound low. Change the duration to stretch the traversal without transposing it.
2. **Trace as tones** follows bright contours with one to eight smoothly gliding voices. A single voice makes the trajectory easier to hear. More voices separate details at different heights.
3. **Spatial FFT** measures repeating textures inside the picture. In the example image, the spacing between stripes narrows from left to right. That produces a rising sound across the same vertical range. Try the same picture with Spectral scan to hear why these approaches differ.

In the Editor, select a section of a recording and open **Edit → Whole track → Media to sound**. Try **Text → Text spectrogram**, type “Xpectrum”, choose **Spectral mask** and compare **Original**. A broadband sound such as rain or room hiss works especially well. Listen for the missing frequencies around the letters. A pure tone has too little energy to carry a detailed outline.

## How it fits into a session

- Opening or dropping a picture or plain text file starts the tool. Multiple creative sources enter a queue. Create the current result, skip a source or cancel the rest. Ordinary audio and MIDI retain their import behavior. The system file picker stays unfiltered to avoid hiding WAVs on iOS.
- Opening a video normally still gives you its audio and picture. A recognized silent movie opens the creative tool. Choose **Video** in the tool for picture-only conversion of a file with sound. An open video's picture is available directly. Pick the input excerpt separately from the length of the resulting sound.
- The source and the measured output have synchronized playheads. Seek, loop or compare the original where available. Edits happen only when confirmed. A newly selected source or parameter supersedes an in-progress preview. A blank or ineffective render cannot silently create a useless track.
- Each source tab retains its controls while the dialog is open. Reopening the tool on the resulting audio version recalls its source and settings in the same browser session. It starts in New track to avoid an accidental second application. A saved project carries the rendered audio. Keep the original media if you want to regenerate the design after a reload.

| Output | Result | Useful for |
| --- | --- | --- |
| New track | Independent 48 kHz floating-point recording. Width of zero gives mono. The track is available in Editor, Console and Meters. | Sound design, layering on the timeline, resampling or export |
| Layer on clip | Adds the generated signal at an adjustable gain, initially −9 dB. Uses the recording's clock and duration. | A moving high-frequency detail, transient cue or tonal gesture |
| Spectral mask | Bright areas preserve energy. Dark areas attenuate the original by up to the selected depth, initially 24 dB. The frequency limits bound the effect. | Cutting shapes out of noise, rhythmic gating and animated filtering |

The last two options act on the active Editor recording. If nothing is selected they use the entire recording. Otherwise the first selection start and last selection end define a continuous mapping. Gaps remain intact and the source clock advances across them. A rectangle, brush, lasso or frequency selection also restricts which frequencies change. Inverting the Editor selection changes *where* an edit can act. Inverting brightness changes *how* the media drives it. A short taper at each cut and the existing edge hardness reduce clicks. Undo restores the original samples and keeps the selection. Float samples above full scale remain editable. Lower gain before an integer export if the preview warns of clipping.

## Mapping catalogue

| Source | Mapping | Information retained | Good test |
| --- | --- | --- | --- |
| Image | Spectral scan | Light at a location | Draw a rising white line on black |
| Image | Edge traces | Sobel gradient magnitude | Compare a skyline with a flat sky |
| Image | Spatial FFT | Local spatial repetition and orientation | Alternate broad and fine stripes |
| Image | Wavetable | A vertical profile defines a cycle, the horizontal axis morphs its shape | Compare a smooth gradient with sharp bars at the same fundamental |
| Video | Motion | RGB change between nearby frames, summed by row | Move a light across a dark still frame |
| Video | Frame brightness | Persistent light by height | Pause the object and listen for the sustained sound |
| Video | Slit scan | A narrow vertical slice at a chosen horizontal position | Move an object across the scan position |
| Video | Color spectrum | Hue weighted by chroma, red at the low end through violet at the high end | Change a colored light without moving it |
| Text | Token pulses | Word or grapheme identity, length, punctuation and spacing | Compare “Rain. 雨. Rain.” with “Rain rain rain” |
| Text | Code bands | Eight bit positions in successive UTF-8 bytes | Compare a one-byte letter with a multibyte character |
| Text | Text spectrogram | The visible, shaped outline of letters and symbols | Use a short word, bold weight and a broad band |

### Image as a spectrum

Choose **Luma** for familiar perceived brightness, **Linear light** for a stronger distinction between highlights and midtones, **Average** for equal RGB weighting, **Lightness** for the midpoint of channel extrema, a single channel to isolate a color, or **Chroma** for the distance between the brightest and darkest channel. Transparency suppresses contributions. Contrast and inversion let the same image reveal different details. Frequency limits and the Mel, logarithmic or linear scale determine where vertical distances land. Choose Mel for a close match to the Editor's axis. Different axes, display ranges and analysis windows can change the appearance of the recovered shape.

The picture is resampled to a 1,024 × 384 analysis grid. A full-image Fourier transform would lose the location of a texture along the time axis. Instead, overlapping 32, 64 or 128 pixel tiles are centered along the scan. Each tile has its weighted mean removed, a separable Hann window and a two-dimensional FFT. Power is combined over radius, with optional weighting for horizontal or vertical detail. Soft compression brings out fine texture. Smaller windows localize a change. Larger windows resolve closely spaced patterns. Repetition is measured in the resampled picture, so it has no absolute frequency in hertz until the user assigns the range.

Wavetable mode mirrors the vertical profile to avoid a jump at the wrap, removes DC, limits harmonics and interpolates adjacent tables. The fundamental controls the repetition rate. Time controls how fast the timbre changes.

### Video as an evolving field

Each sampled picture contributes one instant. Horizontal position contributes stereo position in the row-based modes. The renderer interpolates successive measurements on a common clock. Motion uses RGB differences to catch changes that keep luma constant. A threshold suppresses low-level camera and compression noise. Camera movement still registers. A cut can make a strong transient and a stationary shot can give silence. Frame brightness is the better starting point for static material.

The decoder requests **only pictures**. Ordered frame extraction uses Mediabunny with WebCodecs where available. A muted native video element can seek through browser-supported formats. Indexed Motion JPEG AVI has a dedicated path. Decoded frames are released after feature extraction. Only compact measurements and a filmstrip are retained. Switching among motion, brightness, 32 interpolated slice positions and hue can reuse one pass over the excerpt.

### Text as structure, code or shape

Token pulses use the browser's Unicode segmenter for words or grapheme clusters, with a local fallback. The pulse identity uses normalized lowercase text. Repeated tokens have the same base pitch. Length affects duration and harmonics, punctuation creates rests, and decay changes articulation. This makes the relationship audible without asking a model to guess meaning or mood. The other two readings intentionally differ. Code bands preserve the original spacing and Unicode representation when encoding the decoded text as UTF-8. Visible text uses the browser's font shaping and collapses whitespace for a single readable line.

The first release favors a local segmenter over a trained tokenizer. It starts without weights, handles many scripts and gives a repeatable explanation for a sound. Script segmentation and glyph availability still vary between browsers. Speech, translation, semantic interpretation and reversible data storage are outside this design.

## Audio design and limits

1. Convert the source to an energy field over time and pitch, a series of band-limited wave cycles, or an event list. Adjacent image cells are integrated when a large area maps to a short time interval or a narrow audio bin. The process is deterministic for the same decoded input and controls.
2. For a new spectral sound, start with seeded partial phases and advance them continuously with slight frequency offsets. At 48 kHz the renderer uses a 4,096-point inverse FFT with 75% overlap and Hann synthesis windows. A single complex transform carries both real output channels. A gentle high-frequency roll-off on perceptual scales helps a broad white field avoid concentrating excessive power at the top of the spectrum. Contour mode instead steers smoothly changing oscillators toward energy-weighted peaks in separate bands.
3. For a mask, use the original recording's complex short-time spectrum. Multiply it by a real attenuation factor and reconstruct with normalized overlap-add. Both channels share the same mask, subject to any channel-specific selection. For pulse, contour and wavetable modes, derive the mask from the synthesized partials. A small amount of frequency spreading keeps narrow tones useful as filters. The mask alone cannot inject a missing frequency.
4. New sounds get a brief edge fade and a single linked gain chosen to cap sample peak at 0.70 and RMS at 0.095. This leaves headroom and preserves contrast within the sound. True peaks and perceived loudness still vary with the source. Layering can exceed full scale. Start at a low listening level, especially with headphones.
5. The blue preview is calculated from the actual output samples. Original and processed views share a display reference. Finite windows trade time for frequency resolution. Very fine typography and short transients blur. The image acts as a control signal. This conversion loses information.
6. Preview synthesis runs in a cancelable worker. Decoded images, the most recent video excerpt, compatible spatial transforms and the original comparison chart can be reused. Applying commits the same rendered PCM, with updates restricted to the affected Editor span. Canceling leaves the original recording alone.

| Resource | Current bound | Implication |
| --- | --- | --- |
| New sound | 0.1–300 seconds at 48 kHz | A five-minute stereo output alone takes about 115 MB of float samples. Start shorter on mobile. |
| Recording edit | Up to 300 seconds and 14.4 million samples per channel | At 96 kHz, choose a span of 150 seconds or less. Inverted selections can span the entire recording. |
| Pitch | 20 Hz through the lower of 20 kHz and 48% of sample rate | A 20 Hz minimum range is enforced. Processing windows can spread some energy around a boundary. |
| Picture | Browser-decodable formats, including PNG, JPEG and WebP | The first still is used. AVIF, HEIC and other formats vary with browser and OS. |
| Video | Up to 300 seconds per excerpt, at most 2,400 pictures, sampled at about 15 Hz for short clips | Time resolution decreases for long excerpts. Very rapid motion can be missed. WebCodecs, platform codec support and seek speed vary. |
| Text files | UTF-8 or BOM-marked UTF-16, up to 1 MiB and 32,768 UTF-16 units | Plain text includes Markdown, subtitles, JSON and CSV as literal text. No commands or markup execute. |
| Text to sound | Up to 160 code points in the visible line. Pulses and bytes need about 8 ms per event. | Shorten the passage or increase duration for dense texts. |

## Local agents

The page API exposes `sonify`, the virtual local route `/v1/sonify` and the tool `xpectrum_sonify`. Use a local file object with `name`, optional `mime` and `base64` (up to 32 MiB of encoded data), inline `text`, or `fromTrack` with the numeric recording ID of an open video. There is no remote fetch by URL. A paired agent needs Edit permission to create a recording. Preview permission lets it propose a layer or mask for review. Track creation adds a new recording immediately. A layer or mask returns a preview ID.

Run in the studio tab after the agent API is ready. This example first creates a sound and then stages a mask against it. The second step keeps the new recording unchanged until review.

```js
const api = window.xpectrum
await api.call('sonify', {
  source: {text: 'Rain. 雨. Rain.'},
  output: 'track',
  settings: {mapping: 'tones', seconds: 4, unit: 'word'}
})
const {revision} = await api.call('state')
const {previewId} = await api.call('sonify', {
  source: {text: 'RAIN'},
  output: 'mask',
  settings: {mapping: 'print', low: 80, high: 8000, depth: 18},
  ifRevision: revision
})
const graph = await api.call('graph', {previewId})
const audio = await api.call('audio', {previewId})
// After review choose one action.
// await api.call('apply', {previewId, ifRevision: revision})
// await api.call('discard', {previewId})
```

Mapping names for automation are `scan`, `edges`, `fft`, `wave` for images, `motion`, `exposure`, `slit`, `hue` for video and `tones`, `bits`, `print` for text. Optional `start` and `end` on the request select a video excerpt in seconds. The output duration is `settings.seconds` for a new track. Layer and mask use the target's time span. Inspect `(await api.tools()).find(t => t.name === 'xpectrum_sonify')` or the OpenAPI schema for the rest of the controls.

## Research behind the design

- [The vOICe](https://www.seeingwithsound.com/voicover.htm), [MetaSynth Image Synth](https://uisoftware.com/docs/metasynth-manual/image-synth-room/) and the [Photosounder guide](https://photosounder.com/Photosounder%20User%20Guide.pdf#page=3) give different precedents for making brightness, pitch and time legible. Xpectrum keeps the left-to-right reading and lets the same image filter a real recording.
- [OpenCV's Fourier transform tutorial](https://docs.opencv.org/3.4.20/de/dbc/tutorial_py_fourier_transform.html) explains spatial frequency. The local, orientation-weighted analysis here preserves when a texture occurs. [Marko Ciciliani on scanline synthesis](https://www.ciciliani.com/uploads/1/3/1/5/131556658/ciciliani_scanline_synthesis.pdf) informed the contrasting waveform route.
- [Aalto's account of Griffin–Lim](https://speechprocessingbook.aalto.fi/modelling/griffinlim/) explains the missing-phase problem. A drawing has no original audio phase to recover. Continuous phase advancement supports fast creative previews. The recording's own phase is available when editing.
- [Alexander Refsum Jensenius on sonifying motiongrams](https://www.arj.no/2013/08/01/smc2013/) motivates reducing movement into time-varying projections. [Pixasonics](https://github.com/balintlaczko/pixasonics) shows why independent feature extraction and sound mapping are useful. [Mediabunny's CanvasSink](https://mediabunny.dev/api/CanvasSink) documents picture extraction in the browser.
- [Unicode text segmentation](https://unicode.org/reports/tr29/) and [Intl.Segmenter](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Intl/Segmenter/Segmenter) guide the distinction between words, user-perceived characters and the bytes used to encode them.

## Listening measurements

In the four-second rendered examples, the same stripe image gave a broad texture under Spectral scan and a dominant frequency that rose from about 182 to 943 Hz under Spatial FFT. The moving-dot Motion example rose from 416 to 1,541 Hz and returned to 428 Hz. The right channel moved from 7.7 dB below the left channel to 7.0 dB above it. With a text-mask depth of 38 dB, the first dark margin of the masked carrier measured 36.3 dB quieter than the original.

These measurements use the rendered 48 kHz stereo WAVs. Dominant frequencies are peaks of summed channel power in 8,192-sample Hann windows at 0.3, 2.0 and 3.7 seconds. Channel differences use 200 ms RMS windows. The text margin covers samples 1,200 through 4,899, starting 25 ms into the recording. Results describe these inputs and settings.

## Review and next experiments

Compare the three readings of the same picture, then try the same moving subject against a fixed and a moving camera. Use headphones at low volume to check the stereo path. Compare a short string in different scripts. Test a mask first on a broadband carrier and then on a narrow tone. Keep the variant that most clearly communicates the source.

The most useful follow-up experiment is a drawable path through an image or movie, so a gesture can control the scan independently of playback time. A second experiment would compare simple frame differences with camera-compensated motion. Both add controls and computation. Neither is required to use the current mappings.
