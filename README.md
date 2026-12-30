# Xpectrum

Xpectrum is a browser-based audio workstation. Record into **Editor**, arrange clips and mix channels in **Console**, and check your signal in **Meters**. Audio processing stays on the device.

[Open the studio](https://xpectrum.xiaotianfanx.com/studio/) · [Take the interactive tour](https://xpectrum.xiaotianfanx.com/) · [Watch the 52-second film](https://xpectrum.xiaotianfanx.com/#film) · [Download the MP4](https://xpectrum.xiaotianfanx.com/download/Xpectrum.mp4)

Try [The Weather Inside Glass](https://xpectrum.xiaotianfanx.com/studio/#demo), an editable 16:20 piece for glass, breath, piano, cello, bass clarinet and electronics. Open the book in Console to play any of the [eight movements and their variations](docs/DEMO.md), retune the resonating glass, or trace how a drawing turns into rain. You can also [listen and skip between the 16 passages](https://xpectrum.xiaotianfanx.com/demo/) or download the [chaptered MP3](https://xpectrum.xiaotianfanx.com/demo/The-Weather-Inside-Glass.mp3?v=4).

Choose **Open → Open files** for local audio or video, **Record audio** for a new take, or **Audio I/O** to set up an interface. The empty Editor offers the same options under **Open or record**.

Use **Open → New from template** to start with a [mixer and track layout](docs/CONSOLE.md#start-from-a-template) for vocals, podcasting, band tracking, beats, film scoring or sound design. The three composition templates include an optional editable loop.

[Recording and Console](docs/CONSOLE.md) covers input monitoring, overdubs, video tracks, region editing, clip alignment, stretching and mixdown. Start with **Console → Add tracks** to record audio or [play and sequence MIDI](docs/CONSOLE-INSTRUMENTS.md). Draw [tempo changes](docs/CONSOLE.md#draw-the-tempo), let individual audio tracks follow the beat and [organize sessions with folders or summing buses](docs/CONSOLE.md#organize-tracks). The [mixer](docs/CONSOLE-MIXER.md) has reorderable inserts, sends and per-track automation. Open **Inserts** for any channel. On an instrument you can [sequence steps, generate a chord progression and use Sparks for melody, bass or drums](docs/CONSOLE-MIDI.md). Play a synthesizer or [build a sampler from files and clips](docs/SAMPLER.md). Keep **Keys** open while switching between the mixer, piano roll and inserts. Choose [Mixdown](docs/CONSOLE-MIXDOWN.md) in the header to audition or render a mix, a stem or a movie. Use **Save session** to download the arrangement, mixer and current audio as a local `.xpectrum` project before leaving the page.

Right-click an automatable control, hold it on a touchscreen or focus it and press **Shift+F10**. Choose **Automate** to open its lane. Disable a lane to keep its points for later. This works on mixer controls, inserts, instruments, sampler pads and MIDI devices.

## Local agent access

[Connect an agent](docs/CONNECT.md) using the [standalone helper](https://xpectrum.xiaotianfanx.com/agent/xpectrum.mjs) and Node 22+. No checkout or package installation is required.

- **Shared tab** — launch `node xpectrum.mjs --pair` through a local MCP client. Ask it for `xpectrum_pair` and approve the code under **Agent → This tab** in the desktop editor. Choose Inspect, Preview or Edit. Listen to proposed edits before applying them or keeping a separate copy.
- **Autonomous** — launch `node xpectrum.mjs --input take.wav` through MCP, or add `--batch` for JSON steps. A fresh Chrome or Chromium profile loads the deployed [agent workspace](https://xpectrum.xiaotianfanx.com/agent/) and takes the editor offline before opening your files.
- **Other clients** — use `--serve` for a local bearer-authenticated HTTP adapter or use the page's JavaScript API, WebMCP registration and [OpenAPI contract](https://xpectrum.xiaotianfanx.com/openapi.json). The [tool reference](docs/AGENT.md) includes before/after media inspection and the offline host for developers.

[Console commands](docs/CONSOLE-AGENT.md) let the agent inspect an arrangement, edit instruments and automation, listen to a staged mix and save audio, video, MIDI or a session. In **Preview** mode the user reviews the proposal before it becomes one undo step. Use `console_monitor` for live levels and controls. The agent can rehearse timed automation as a preview or perform a linked fader move during playback with Edit permission. The production helper checks for signed updates at launch. If `node xpectrum.mjs --version` is unrecognized, replace the old copy once. See [automatic updates](docs/CONNECT.md#automatic-helper-updates) for offline behavior and version pinning.

## Features

- [Multitrack recording, arrangement and mixing](docs/CONSOLE.md) with input mapping, punch, buses, aux sends, effects, automation and editable output tabs
- [Editor with a waveform blend control and music analysis](#editor-and-analysis) for the active recording
- [Media to sound](docs/MEDIA-TO-SOUND.md) turns images, video frames or text into a new recording, an added layer or a spectral mask on an Editor selection
- Paged PCM and floating-point WAV import plus browser decoding for other formats
- [Floating video preview and local audio extraction](#opening-videos) with a choice of soundtracks
- [A/B/C listening and meter overlays](#comparing-recordings) for multiple recordings
- [Playback speeds from 0.5× to 2×](#changing-speed) with optional pitch preservation
- Fourteen [individually configurable meters](docs/METERING.md#customizing-one-meter) with saved settings, a global freeze and independent resets
- [Live pitch and staff notation](docs/METERING.md#pitch-and-staff-notation) with note names, tuning in cents, chord recognition and a configurable noise gate
- Mid/side levels, multi-band correlation, loudness standards and targets, adjustable spectrum, stereo imaging, waveform and live spectrogram
- Permission-based tab or system audio capture where supported, with a separate microphone option
- Mono and stereo file support for v1 workflows
- Rectangle, time-range, frequency-range, lasso, and brush selection tools
- [Move or copy audio in time and frequency](#moving-and-copying-a-selection) with touch, mouse or keyboard
- [EQ, loudness, noise gate, spectral repair, de-noise, de-click and de-hum](#whole-track-processing) with previews
- [Local stem separation](docs/STEM-SEPARATION.md) with four independent gains, solo, mute and editable tabs
- [Pitch automation and time stretching](#pitch-and-time) with independent playback speed
- [Automatic time alignment](#matching-time) for comparing mixes and vocal takes
- [Manual and instant gain edits with adjustable edge hardness](#adjusting-gain)
- Per-recording undo and redo for selections, tool settings, graph gestures and rendered audio edits
- Playback transport with [Solo and Invert](#listening-to-a-selection), [selection looping](#looping-a-selection) and volume control
- [Audio and video export](#exporting-audio-and-video) for whole takes, time ranges, isolated regions or individual channels
- Embedded fingerprint/watermark controls with payload, key generation, embed, and detect flows
- Tiled WebGL2 spectrogram with a Canvas 2D fallback
- Worker-based WebAssembly SIMD analysis and incremental gain edits

## Tech Stack

- React 19
- TypeScript
- Vite
- Tailwind CSS
- Zustand
- Web Audio API, WebCodecs and [Mediabunny](public/third-party-notices.txt)
- AudioWorklet
- WebGL2 and Canvas 2D
- Web Workers and WebAssembly SIMD with a JavaScript fallback

## Getting Started

### Prerequisites

- Node.js 20 or newer
- npm

### Installation

```bash
npm install
```

### Run Locally

```bash
npm run dev
```

Open the [homepage](http://localhost:3000/) or go straight to the [studio](http://localhost:3000/studio/). The production build also includes the offline [agent workspace](http://localhost:3000/agent/).

### Build

```bash
npm run build
```

### Preview Production Build

```bash
npm run preview
```

## Available Scripts

```bash
npm run dev
npm run build
npm run preview
npm run lint
npm run test:tour
npm run test:selection
npm run test:watermark
npm run test:dsp
npm run test:audio
npm run bench:dsp
```

- `dev` starts the Vite development server.
- `build` creates a production build in `dist`.
- `preview` serves the production build locally.
- `lint` runs TypeScript checks with `tsc --noEmit`.
- `test:tour` exercises the built landing page, audio controls, mobile layouts, film delivery and reduced motion in Chromium. Run `npm run build` first.
- `test:selection` runs spectrogram view tests.
- `test:watermark` checks embedding, detection and compatibility with the reference transform.
- `test:dsp` checks the FFT, gain, history, restoration, peak ceilings, stem processing, the playback worklet and audio export.
- `test:stems` runs all three packaged separation models on a synthetic stereo signal with the WASM backend.
- `test:audio` checks WAV and video import, playback and capture routing, meter calculations, the live input worklet, layout persistence and delayed analysis.
- `bench:dsp` builds and serves a separate [browser benchmark](docs/PERFORMANCE.md).
- `build:dsp` rebuilds the checked-in module after changes to [the Rust kernel](dsp/README.md). Normal builds require only Node.js and npm.

## Project Structure

```text
src/
  components/          React UI components
  lib/                 Audio, spectrogram, playback, export, and watermark logic
    dsp/               WebAssembly module, worker pool, PCM pages and tests
  App.tsx              Application shell
  store.ts             Zustand application state

public/
  xpectrum-audio-worklet.js

bench/                 Standalone browser benchmark
dsp/                   Rust source and kernel documentation

docs/
  PERFORMANCE.md
  DESIGN.md
  IMPLEMENTATION_PLAN.md
```

## How It Works

Xpectrum decodes local audio in the browser, analyzes it into short-time Fourier transform data, renders a spectrogram, and lets users create visual selections over the time/frequency plane. Gain edits update the selected time spans and their overlapping windows. Undo history shares the unaffected audio pages and spectrogram tiles.

The fingerprint workflow is designed around embedded audio watermarking rather than database-backed acoustic matching. A payload and key configuration are used to imprint a detectable mark into the audio itself, then detection operates against the opened audio and detector token.

## Editor and analysis

The **Editor** starts with the Klein blue spectrogram. Drag the slider below the timeline toward **Waveform** to bring in the vermilion waveform. At the center both layers are fully opaque. Moving beyond center fades the other layer. Tap either label for a single layer or the layers button to center the slider. Both views follow the same source time as you zoom and pan.

In **Tools → Analysis**, choose **Run analysis** to calculate all available measurements. Adjust the input, time step, gate, onset sensitivity, tempo range and tempo window as needed. The analysis uses the entire current edit of the active recording, independent of volume, monitoring, loops and speed. **Setup** changes the next run. Switching files or returning with Undo recalls the last results for that version in this browser session.

- Inspect the playhead readings or expand **Track summary**. Only the fundamental appears by default. Use the eye buttons to layer the local tempo, spectral centroid, 85% roll-off and onset marks. The scale on the right shows BPM. The arrows jump between attacks.
- **LUFS-I** shows integrated loudness for the full track. Select **Momentary LUFS** (400 ms) or **Short-term LUFS** (3 s) to follow loudness at the playhead.
- Choose a **Detail lane** to view a separate time series or heatmap. Tap the lane to seek. Move vertically over a heatmap to inspect a pitch class, Mel band or coefficient at the playhead.
- On a phone, Analysis opens in the same full-height drawer as Edit. Close the drawer or tap **Tools** again to see the timeline. Tap a time to seek or pinch to zoom. Switch to **Edit** to draw with the overlays visible. **Hide all** hides the analysis without deleting it.
- **Download result** saves selected time series, track statistics or onset times as CSV, TSV or JSON. Choose multiple formats to receive a ZIP. Use **Visible** to save the active overlays and detail lane. [Analysis methods and limitations](docs/ANALYSIS.md) explains the measurements.

## Comparing recordings

Use **Open → Open files** to select multiple files at once. Choose **Open another → Open files** to add another take. The first new file opens automatically. Each recording has its own letter, color, edit history, selection, zoom and playback gain. Xpectrum reads files one at a time to limit temporary memory. Close unused takes to free up space on a phone.

- Choose **Listen** A, B or C, or use the number keys **1–9**. Open the headphones menu to check full filenames, durations, sample rates and channel counts. Switching keeps the current time in seconds and continues playback if it was running. Only one recording is audible. A shorter take stops at its end.
- In **Meters**, choose additional letters under **Overlay**. The selected recordings share the cursor. Their colors identify the traces and values on each instrument. Switching the audible take within the group keeps the measurements. See [comparing meters](docs/METERING.md#comparing-meters).
- For a repeated comparison, select a phrase in **Editor** and enable **Loop** before switching recordings. The same time ranges apply across takes, including the gaps to skip. Choose **Match → Time alignment** if the recordings have different lead-ins.
- Use **×** to close the current take. In **Editor**, the list with an × closes all recordings. Save any edits first.

## Whole-track processing

Read [the processing guide](docs/WHOLE-TRACK.md) for all 27 tools, signal-flow details, quality tests, trade-offs and repeatable performance measurements.

Drag either dashed purple line or its value tag on the waveform or spectrogram to change the level. Both polarities, every channel and the tool slider move together. Double-click or double-tap to reset. Adding a second finger switches to zoom and cancels the level change. They use the waveform amplitude scale even when the spectrogram is visible. The lines are symmetric around zero and merge when they are less than two pixels apart. De-clip and Noise gate show the detection threshold. De-ess shows the RMS threshold of the selected band. Normalize, Clipper and Loudness show the target or ceiling in dBFS or dBTP. True peak can occur between samples. De-noise has a separate threshold curve in the noise profile because its threshold varies with frequency.

The waveform makes room for peaks above 0 dBFS during preview and after applying an edit. The display scale has no effect on audio gain or export levels.

Double-click or double-tap a parameter in **Edit** to restore its individual default. This works on sliders, values, EQ bands and the amount dial. A pitch point returns to zero offset, a stretch curve point to 100%, and a stretch pin returns toward its original timing within the limits of adjacent pins. Playback speed resets to 1× and the layer blend resets to the center.

In **Editor → Edit**, find **Whole track**. On a phone, first tap **Tools**. The tools process the current recording or the video's decoded audio mix. Spectral Repair targets drawn regions. Time stretch always uses the whole track. Selections still control looping and Solo. Changing a parameter automatically previews the effect in playback. Toggle **Preview** to compare with the original. Opening a tool never starts playback by itself. Preview is temporary. **Apply** creates one undoable edit, redraws both layers and updates the audio used for export. Closing a preview, changing takes or moving to Meters never commits audio. Each open recording keeps its own settings.

### Equalizer

During playback, amber shows the EQ input and teal shows the output. These spectra use a −90 to 0 dBFS scale and share the frequency axis with the blue filter curve. Low latency mode measures both sides of the playback filters. Linear phase mode analyzes the original audio at the playhead alongside the rendered output. With Preview off, the predicted trace uses the current EQ response. The spectrum in **Stereo image → Advanced width** shows the playback output. Spectrum updates stop when the graph is hidden or playback pauses.

Drag a numbered point horizontally for frequency and vertically for gain. Select the band to change shape, frequency, gain or Q numerically. Low cut, high cut and notch use frequency and Q. Add up to eight bands and bypass individual ones with their checkboxes. Drag the **Amount** dial up or right, or focus it and use the arrow keys. At 0% the signal passes unchanged. At 100% each band has its configured response. The dial scales shelf and bell gains in dB and blends each cut or notch with unity.

- **Low latency** uses a cascade of biquads. Play while adjusting. The player crossfades filter changes. The real-time filter runs after playback speed and selection processing. Audition at 1× without Solo to hear the full-track response.
- **Linear phase** uses a centered symmetric FIR. The finite kernel smooths very narrow features and can introduce pre-ringing, but keeps the original length and timing. Changing a parameter starts a new render.

When multiple recordings are open, choose a **Reference** and click **Match EQ**. Xpectrum fits eight editable bands to the difference between the average spectra, compensating for overall level and reducing the influence of near-silent bands. Use **Amount** to moderate the result. Matching tone does not match loudness.

Close the dialog to keep the small response graph and dial in Edit. Applying EQ again processes the last edit a second time. Boosts can exceed full scale. Xpectrum keeps floating-point peaks internally, so check headroom before integer export.

### Normalize

Choose **Sample peak** (dBFS) or **True peak** (dBTP), then set **Target peak** with the slider or the dashed guide on the timeline. Normalize finds the highest peak across channels and applies one gain to the recording. It preserves dynamics and relative channel levels. For a loudness target and peak ceiling together, use **Loudness**.

### Phase

Choose **Auto** to balance positive and negative waveform peaks. Xpectrum searches constant phase rotations using a Hilbert transform, peak imbalance and waveform skew, with a penalty for increasing peaks. **Link channels** uses a shared rotation to preserve relative phase. Turn linking off to solve channels individually, then choose **Fine-tune angles** to adjust the estimates. Check the result in mono when using independent rotations. Phase addresses waveform asymmetry. For timing differences between takes, use **Match**.

For unedited multichannel imports, Phase can reopen up to eight original channels locally and rotate them before the stereo mix. LFE stays out of the mix. Turn off **Rotate source channels** to process the stereo mix directly. After a stereo edit, Phase uses the edited audio. Undo back to the original to regain individual source controls. Exports follow the editor’s mono or stereo layout.

### Loudness

Set integrated loudness in LUFS and the true peak ceiling in dBTP. The calculation starts automatically. Review the measured before and after levels, toggle **Preview** to compare, and choose **Apply loudness** to keep the result. The separate **Match** control in the recording bar affects listening only.

The processor uses the same gated BS.1770 loudness measurement as Analysis. It first tries a constant gain. If the peaks would exceed the ceiling, it searches different drive, lookahead and recovery settings using a K-weighted energy profile and the same multi-filter peak estimates up to 16× as Normalize and Clipper. A single gain envelope keeps the channels linked. It remeasures the rendered samples and corrects residual error within the ceiling. If both goals cannot be met, the measured shortfall appears before applying. At least 400 ms of audio above the loudness gate is needed. True peak is an estimate at the source sample rate. Lossy encoding or resampling can change peaks.

### Mixing

With **Track** enabled, Left gain and Right gain show the matched levels plus your trims. Double-click or double-tap either gain to restore its matched value. Switching to Off restores the manual trims alone. Both sliders use the same scale and limit the total boost to 18 dB in every mode.

Use **Mixing** in the first group for left and right gain, independent polarity inversion and channel delay. Positive delay shifts the right channel later, negative delay shifts the left. Enter either samples or milliseconds (up to 100 ms). The two fields follow one another at the nearest whole sample. The undelayed channel starts at sample zero. The other channel starts after the delay, and the track extends by that amount to keep its full tail. Mixing a mono recording creates two copies for left and right processing.

On stereo recordings, **Track** matches whole-recording RMS. **Adaptive** follows a moving one-second RMS window with smoothed transitions. Both lower the louder channel by up to 18 dB before manual gain adjustments. Matching defaults to **Off**. Leave it off to preserve intentional channel differences.

**Mid gain** adjusts the center sum and **Side gain** adjusts the stereo difference after channel delay, trims and polarity. Check mono compatibility after using delay or inversion.

### Noise gate

Set the threshold in dBFS. **Reduce** lowers quiet audio by the chosen depth. **Mute** silences it without cutting time. A peak on either channel opens both. Fade in begins ahead of the crossing, Hold keeps the gate open across brief gaps, and Fade out controls its return to the reduced level.

The teal overlay covers affected time ranges on both the waveform and spectrogram. The line drops as the gate closes. The readout follows attenuation at the playhead. On mobile, the controls sit below or beside the graph. Collapse the panel to expand the view. **Trim** cuts fully closed gaps that meet **Minimum gap** and joins the remaining material with the opening and closing fades. This shortens the track and retimes linked video. Shorter gaps stay intact.

### Stem separation

Choose **Edit → Stem separation**. **Lite** is the default on touch-first devices and uses about 221 kB for its model and engine. It gives a quick estimate with more bleed between parts. **Fast** (22.83 MB) improves isolation. **Detail** (10.25 MB) gives the best isolation in our tests and needs more time and memory. Check the size and any saved files before choosing **Separate stems**. The browser downloads the selected model on demand. Audio stays on your device.

Use **M** to mute, **S** to solo and each slider to set the gain of vocals, drums, bass or other instruments. **Apply mix** writes the current balance to this recording. **Open as tabs** creates editable and exportable recordings for the checked parts. Stems can contain bleed. See [model choices, browser requirements and reference measurements](docs/STEM-SEPARATION.md).

### Restoration

Affected regions appear on the timeline automatically during preview. Toggle **Preview** during playback to compare the processed and original audio. **Listen to removed signal only** plays the difference to help you hear when a setting affects the music. **Apply edit** keeps the cleaned audio, even when listening to the difference.

- **Ambience Match** learns from an open source recording. Choose **Whole source** or draw time ranges in the source and choose **Selected time**. Set **Ambience threshold** below dialogue but above the room sound. **Static** models steady room tone. **Dynamic** follows changes in texture and level. **Movement** brings those changes forward and **Randomness** reorders them. Use the **Source** and **Destination** buttons to compare during playback. **Original**, **Mix** and **Ambience** audition the destination dry, mixed or with the new background isolated. **Apply** always adds the previewed background to the entire destination, switches to that file and leaves the source unchanged.
- **Spectral Repair** reconstructs sound inside a spectrogram selection. Paint over a defect with a small margin. **Horizontal** predicts missing audio from nearby frames. **Vertical** interpolates between nearby frequencies. **2D · Both** blends both estimates according to the distance to clean audio. Strength blends the repair. Reconstruction is an estimate, particularly on long gaps or changing notes.
- **De-noise** reduces background sound underneath music. Mark room tone and choose **Learn selection** to store a per-channel noise print from the selected time intervals. The print stays available when you change selections. **Automatic** estimates noise from low-energy frames at each frequency. Adjust reduction, threshold and smoothing while listening for lost detail. Open **Edit reduction EQ** and drag the blue octave handles up to add reduction or down to protect a band. The original print is gray, the threshold is dashed amber, and green estimates the residual noise. The strip below shows how much signal energy was cut by frequency, averaged over the track. While updating, the graph uses a noise-only prediction. Double-click or double-tap a point to reset it. **Reset EQ** flattens all overrides.
- **De-click** interpolates short impulsive defects. Purple marks locate the repaired clicks by channel. **De-crackle** raises sensitivity for smaller clicks. Start conservatively on percussion.
- **De-plosive** targets brief low-frequency bursts from breath and microphone bumps. **Sensitivity** adjusts detection, **Stress** sets maximum attenuation (0–24 dB) and **Frequency limit** sets the crossover. Teal shading marks affected ranges. Use **Listen to removed signal only** to check for bass notes or kick drums caught by the detector.
- **De-breath** finds inhalations in spoken or sung vocals. Listen to the removed signal and lower **Sensitivity** if you hear consonants. **Attenuate** keeps some breath at the chosen reduction. **Gate** mutes the interior. **Edge fade** smooths both boundaries. See the [detector evaluation and credits](dsp/breath/README.md).
- **De-wind** targets gusts hitting the microphone, including sustained rumble. Set **Frequency limit** just above the affected bass, then raise **Sensitivity** if gusts are missed. **Reduction** caps attenuation. Increase **Protect pitched bass** to spare held notes. Teal marks show activity in each channel. For a short breath pop between words, also try De-plosive.
- **De-reverb** learns a starting **Room decay (RT60)** and **Keep early sound** interval when you open it. **Auto** samples the track. To learn from a particular sound, select it with its tail and tap **Selection**. Both process the entire recording. The graph shows an estimated impulse envelope. Blue marks protected early sound, gray shows recorded peaks when an isolated tail is available and teal shows the estimated decay. **Profile smoothing** blends neighboring bands. You can fine-tune the learned values or choose **Manual** for a single decay time. Check the [method and measurements](docs/WHOLE-TRACK.md#learning-the-room) for limitations.
- For either tool, use **Listen to removed signal only** to check for lost voice, bass or natural sustain. Reduce the strength if wanted sound comes through. Applying the edit always keeps the processed recording. Overlapping reflections can remain, and a clipped or fully masked signal cannot be recovered by attenuation.
- **De-ess** attenuates the sibilant band when it becomes pronounced. **Attack** sets how quickly reduction builds. At 0 ms it reacts immediately. Try 10–25 ms to keep more of the initial consonant. **Release** independently sets how quickly the cut recedes. Teal shading shows reduction over time and a brighter stripe marks the band in the spectrogram.
- **Clipper** trims transient peaks without automatic makeup gain. Choose **Hard** for an abrupt cutoff or **Soft** for a gradual bend beginning the chosen number of dB below the ceiling. **Sample peak** sets the maximum sample level in dBFS with optional 16× oversampling. **True peak** sets the limit in dBTP. It clips at 16×, filters back to the source rate, checks the resulting samples with several reconstruction filters up to 16×, corrects remaining overs and verifies again. The verified peak applies to that edit at the original rate. Later gain, sample-rate conversion, quantization or lossy encoding can change peaks. Red tips extend from each clipped peak to its original height. **Listen to removed signal only** isolates the difference.
- **De-clip** estimates missing peaks from the intact waveform on both sides, a matching quieter channel when available and the local spectrum. It checks the shape of low notes before extrapolating. Set the threshold just below the plateau and adjust restoration strength. Teal tips extend from the original flattened peaks to the reconstructed waveform in each channel. A threshold crossing alone does not imply damage. Only peaks that the preview actually repairs are highlighted. Zoom in to inspect individual samples. **Listen to restored signal only** isolates what was added. Long or badly damaged peaks may be unrecoverable.
- **De-hum** follows a 50 Hz, 60 Hz or custom fundamental and its harmonics. Set drift to zero for fixed hum. The preview reports the frequency range it tracked. Amber lines mark the frequencies removed from each channel. Brighter lines indicate stronger hum.

### Fade and stereo image

- **Fade** applies a fade in or out independently to each selected time range. Without a selection it spans the entire recording. Choose a linear, smooth, equal-power or exponential curve. Drag any nonlinear curve or adjust **Curvature** to change its shape. The dashed reference marks the original curve. Double-click or double-tap to reset.
- **Stereo image** provides equal-power panning and stereo width. Mono inputs produce a panned stereo output. Use **Mixing** for gains and polarity.
- **Advanced width** switches from the single width slider to two to six independent bands. The initial three bands inherit the slider value. Drag a blue circle vertically to set width (0–200%) or a green divider horizontally to move a crossover. Select a numbered band for exact values, **Split band** or **Remove band**. Double-click or double-tap a handle to reset it. Collapsing Advanced width returns to the single slider and retains your band settings.
- To center bass, set **Band 1 width** to 0% and adjust **Upper crossover**. The blue curve includes the smooth crossover transitions. Advanced mode adjusts the side signal after panning and preserves the mid signal. Each crossover uses a zero-phase filter with a 48 dB per octave roll-off.

## Pitch and time

The fast preview synthesizes blocks around the playhead on demand and retains up to 48 blocks. A worker renders the full track in the background after you finish adjusting a control. **Apply** reuses the finished audio and spectrogram when available. A seek primes the local synthesis window, so the first transient can differ slightly from continuous playback.

Run `node --import tsx bench/time-preview.mjs 180` to compare preparation of 4,096 stereo frames near the middle of a three-minute recording with rendering the whole file. At 48 kHz on the development machine, the median of nine initial block reads was 7.44 ms for pitch and 7.77 ms for stretch. The full renders took 2.43 s and 2.08 s respectively. These figures measure synthesis only. Browser scheduling, drawing, device buffering and the output route add latency.

- **Pitch shift** changes the whole track by semitones and cents without changing its duration. With **Pitch automation** on, tap directly on the main spectrogram or waveform to add points. Drag to change timing and pitch, or choose **Freehand** to draw a continuous offset. The center line is zero, with an octave above and below. Select a point for exact adjustment in the side panel. Uncheck automation to hear only the base shift.
- **Time stretch** starts with **Whole track duration** (25–400%). The readout shows the original and resulting duration in seconds. Choose an algorithm and either **Interval** or **Curve**. Each mode keeps its own edits when you switch. Only the active mode affects playback and Apply.
- **Interval** lets you pin sounds to the timeline. Tap a sound, then drag its numbered line horizontally. A dashed marker shows the original time. The endpoints follow the whole-track duration and pins stay in order. Each interval supports ⅛ to 8 times its original duration.
- **Curve** starts with a horizontal line at 100%. Tap to place points, drag them, or choose **Freehand** to draw on the waveform or spectrogram. The vertical scale runs from 50% to 200%. Raising the line stretches a passage and lowering it compresses the passage. **Local stretch** sets an exact value for the selected point. This multiplies the whole-track setting, so the resulting duration changes as you draw. For example, a flat 200% curve at a base of 75% gives 150% of the original duration.
- On a phone, draw or move pins directly in the visible timeline. Collapse the panel for more space and reopen **Tools** to change settings. Pinch with two fingers to zoom, or tap the bottom ruler to seek. Delete a selected interior point or pin with the trash button or Delete key.
- **Music** preserves pitch using a [stereo-linked phase vocoder](docs/WHOLE-TRACK.md) with transient level correction. **Rhythm** preserves pitch using short, correlated waveform overlaps. **Varispeed** links pitch to local speed with bandlimited resampling. Extreme shifts and short intervals can introduce artifacts.
- The player renders audio near the cursor first. While you drag, the graph projects the source spectrum and waveform onto the new timeline. The completed render replaces the estimate with measured samples and a new spectrogram. The cursor follows output time on the graph. The transport retains the original recording position until you apply the edit. Footer speed runs independently and never changes exports. Applying updates the selection, playhead and waveform, and retimes video preview and picture export. Video retiming requires browser support for decoding and encoding the picture.

After you apply a stretch, reopen **Time stretch** to refine it. Pins follow the sounds to their rendered positions. Duration and curve values return to 100% so you can make a new adjustment from the current timing. Pinch to zoom in when pins are close together. Undo and redo recall the corresponding anchors for that recording during the session.

## Coloration

Open **Edit → Coloration**, directly below **Time stretch**. Use the power buttons to combine stages in the order shown. Tap the name to expand a stage without changing its power. **Wet mix** blends the chain with the time-aligned original. **Output** adjusts the combined level in dB. Compare with **Preview**, then **Apply edit** to commit all four stages as one editable history step.

- **Saturation** starts in full-band Tape mode. Tube adds asymmetric harmonics and Soft applies symmetric saturation. In **Multiband**, drag the numbered circles vertically for drive and the teal dividers horizontally for crossovers. Select a band to change its curve or adjust the exact frequencies. Split and remove bands to work with two to six ranges. Drive at 0 dB leaves that source band dry. The blue line shows drive settings and the orange spectrum follows playback. Generated harmonics can extend outside the source range.
- **Overdrive** offers Crunch, Diode and Wavefold. The tone cutoff shapes the new distortion.
- **Exciter** generates even, odd or combined harmonics from audio above the cutoff. Raise Excitation gradually.
- **Formant** shifts broad resonances in semitones without transposing individual notes. Increase smoothing for more widely spaced harmonics. A sparse sound may have too little material at the target frequencies to produce a clear shift.

### Processing and references

The existing local audio worker renders previews, reports progress and reuses the result on Apply. These tools require no model download or audio upload.

- De-reverb checks for a fixed early echo across multiple passages, then uses delayed linear prediction and linked spectral tail suppression. The analysis window adapts to the sample rate. See [NARA-WPE](https://github.com/fgnt/nara_wpe) for the underlying prediction approach.
- De-wind combines low-frequency dominance, level, periodicity and phase coherence. It distinguishes near-DC pressure from broader gusts and protects sustained notes. The detector runs on a low-passed, decimated signal. [Wind Noise Management in Hearing Aids](https://pmc.ncbi.nlm.nih.gov/articles/PMC8463128/) discusses the cues and the limitations of microphone correlation.
- Saturation uses complementary zero-phase crossovers. Nonlinear stages oversample at 4× to 64× depending on the curve and drive. The processor filters the generated difference before mixing it back into the dry signal. Hard distortion can still alias at extreme drive. The exciter uses a filtered parallel path, a design also explored in [FFmpeg’s audio exciter](https://github.com/FFmpeg/FFmpeg/blob/master/libavfilter/af_aexciter.c). Formant warps a smoothed [spectral envelope](https://www.dsprelated.com/freebooks/sasp/Spectral_Envelope_Extraction.html) while keeping the original bin phases. It limits boosts in spectral gaps and compensates for changes in frame energy.

## Listening and emulation

The last group in **Whole track** offers three ways to audition a recording or print a creative effect. Each runs locally, follows the editor preview switch and supports undo.

- **Streaming Preview** combines a service tier or custom codec with playback loudness settings. Compare the original and decoded spectra, listen to the difference or apply the simulated playback. Apply always writes the processed mix.
- **Sound Systems** ranges from earbuds and headphones to cars, speakers, rooms, radios and tape. If you use headphone compensation for checking a mix, return **Listening through** to **Flat reference** before printing for others.
- **Mic Emulator** uses a source mic or **Unknown / flat**, a target profile, distance and angle. Set **Character** to zero to check only the tonal difference.

See [listening models, controls and sources](docs/LISTENING.md) for the service evidence, device references and limits.

## Matching time

Open two or more recordings, choose **Match → Time alignment** and select a reference letter.

- For two mixes of the same performance, use **Fixed offset → Find offsets**. The search compares transients and refines the delay using waveform correlation.
- For separate recordings of a vocal phrase, try **Vocal takes → Find matches**. The search compares changes in spectral energy across frequency bands at several tempos. It then adjusts local timing along the best paths, using pitch-preserving waveform overlaps. **Max stretch** limits the duration change of each interval. The default ±20% allows 80–120% of the original interval. Set the limit to zero for a fixed offset.
- Open **Search settings** to narrow a search around an expected delay. If B sings the phrase about two seconds later than A, try an expected offset of 2 s with a search radius of 0.5 s. A radius of zero searches the entire recording. Raise minimum overlap or fit to reject weaker matches. Overlap is measured against the shorter take. Smaller anchor spacing follows individual syllables more closely.

The waveform overview shows the complete aligned takes. Blue highlights mark matching passages, white-outlined teal markers show stretch pins and the vertical cursor follows the active take. Closely spaced markers share space in the overview. All pins remain editable after rendering. Tap to seek. If a phrase repeats, choose an alternative offset beside the take. Fit is a similarity score. Check the result by ear with **Preview**, **Play** and the letter buttons before rendering.

**Match playback to A** keeps the alignment for A/B switching, loops and meter overlays in this session. The files and exports retain their original timing. **Turn off alignment** leaves any linked loudness gains intact.

**Render match to A** writes the timing into the editor. The shared timeline runs from the earliest aligned start through the latest aligned end. Xpectrum adds silence where necessary, keeping every lead-in and tail. Each file keeps its own sample rate. Unmatched takes stay unchanged. Open **Time stretch → Interval** to adjust the generated pins. Undo applies to the current take. Export each edited take to save it.

## Matching playback levels

With two or more recordings open, select **Match → Loudness** in the recording bar, pick a reference and check the proposed gains. **Match playback to A** links the faders in this session. Reopen the dialog and choose **Turn off matching** to recover the manual settings. **Render match to A** writes the displayed gains into the matched audio, including any common trim. The matched faders return to 0 dB, and each take has its own undo step. The button labels follow the selected reference letter.

The target is the reference’s full-track integrated LUFS plus its manual playback gain. For example, a −14 LUFS reference at −2 dB sets a −16 LUFS target. A −21 LUFS take receives +5 dB. If a take would exceed +12 dB gain or 0 dBFS sample peak, Xpectrum lowers the whole group by the same amount and shows the reduction. This check covers source samples only. Intersample peaks, Solo and speed processing can still exceed full scale.

While linked, moving the slider on any matched take moves all of them equally. **Reset match** returns to the calculated target. Xpectrum measures each full edited recording in the background and reuses the result on switching or undo. Added takes join automatically. Muted takes, clips shorter than 400 ms and recordings below the loudness gate are excluded. Closing the reference ends matching.

Double-click or double-tap either playback slider’s thumb to reset the current take to **0 dB**. Linked takes follow when the limits allow. If that would exceed the group’s range, Xpectrum turns matching off and resets the active take.

Use the speaker slider to match takes by ear. Each recording starts at 0 dB (unity). The bottom stop mutes playback and the upper limit is +12 dB. Tap the dB value for a larger slider, 0.1 dB adjustments and **Reset to 0 dB**. The headphones menu lists the saved levels. Settings stay with each open take and alternate video soundtrack in the current session. Edits and Undo preserve the playback gain.

For example, if A measures −14 LUFS and B measures −18 LUFS, try setting A to −4 dB and keeping B at 0 dB. Reducing the louder take preserves headroom. Playback gain leaves the file, exports, analysis and comparisons in Meters unchanged.

The thin bars at the right of **Editor** show sample peaks in dBFS after playback gain, Solo, Invert and speed changes. Hover or press and hold for exact values. A line holds recent peaks and a red light warns when the signal exceeds full scale. Lower the slider if that happens. The reading precedes hardware volume and any clipping at the device.

For surround files, blue L/R bars show the audible stereo mix. Numbered green bars follow the original channels in decoder order with the same listening gain. These source indicators use peaks over 256 samples, before stereo edits or spectral audition. They include the low-frequency effects channel even when the mix omits it.

## Changing speed

Press **1×** beside **Loop** to choose 0.5×, 0.75×, 1×, 1.25×, 1.5× or 2×. **Preserve pitch** starts enabled. Turn it off to let the pitch follow the speed. The picture follows the same playback clock. Speed only affects what you hear and see during playback. Meters and exports use the timing and pitch of the edited source.

## Undo and redo

Choose **Undo** or **Redo** in Tools. The same controls are available inside the EQ dialogs and the mobile processor panel. Use **Ctrl/⌘ Z** to undo and **Ctrl/⌘ Shift Z** or **Ctrl Y** to redo. A slider drag, a numeric entry, a drawn curve or a pin move each counts as one change.

For example, draw a region, adjust the gain and choose **Apply Gain**. The first undo restores the audio and keeps the region and gain setting. The next undo restores the slider. A third undo removes the region. While placing a copy or move, undo and redo step through draft positions until you paste, replace or cancel.

Each open recording keeps up to 256 steps and 50 audio versions in memory for this session. Making a new edit after undo replaces the redo branch. Playback, zoom and panel navigation leave the history alone.

## Resizing and finding similar regions

Drag a rectangle’s edge or corner to resize it. Time ranges resize horizontally and frequency bands resize vertically. Both stereo panes follow the same edit. Starting a pinch cancels the pending resize. Drag away from an edge to draw a new selection.

Choose **Edit → Find Similar** below the selection tools. Xpectrum searches the full recording using the most recently drawn region. **All bands** allows matches at other frequencies. **Same band** searches only along time. Time selections always search along time and full-duration frequency selections search vertically. Brush and lasso matches keep the original outline.

Use **Previous** and **Next** to cycle through candidates in time order. The focused match turns purple, shows its score and moves the playhead to its start. Loop and Solo temporarily follow that candidate. Turn Preview off or leave Find Similar to return to the drawn regions. **Add matches** includes every candidate above or at the threshold.

The similarity percentage scores spectral pattern and level agreement. Treat this score as a heuristic. Lower the threshold to see more matches, up to 100. Toggle **Preview** to check the teal outlines. **Add matches** adds the visible candidates to the drawn mask in a single undo step, before any selection inversion. The search runs locally on the existing spectrogram and leaves audio unchanged.

## Adjusting gain

In **Tools → Edit**, use **Frequency** to select a steady noise across the recording, or draw a more specific region with **Rectangle**, **Time**, **Lasso** or **Brush**. Set **Gain** and choose **Apply Gain**. In **Instant** mode, set the controls before drawing.

**Edge hardness** starts at 100% for a sharp boundary. Move it toward **Soft** to taper the gain inside the selection. At 0% the transition can extend up to 180 ms in time and 24 FFT bins in frequency. Narrow selections use a shorter transition so the middle still gets the requested gain. Overlapping shapes act as a single selection. Use **Undo** to compare.

## Exporting audio and video

Apply the current tool to include it in the file. Xpectrum keeps samples above 0 dBFS in floating point during editing and flags them below the graph. Reduce gain or use Loudness before exporting to an integer format. A 32-bit float WAV or MOV can preserve the peaks for further processing. Playback gain does not change the export.

**Dither** appears for 16- and 24-bit PCM in WAV, AIFF and MOV. **Auto** uses triangular dither unless the original integer samples already fit. **Off** rounds without dither. **High-pass triangular** moves noise toward the treble. Dither only affects the last conversion to integer samples.

Use **Play audition** to loop six seconds from the playhead or the end of the export. **Source** plays the edited audio after range, channel and sample-rate conversion. **Export** plays the decoded PCM codes. **Difference** plays their difference. Hold **+40 dB** to monitor the error with a level limit and release to return to unity. Keep normal listening volume. See [Dither and audition](docs/DITHER.md) for measurements and limitations.

In **Editor**, choose **Export**. On a phone, open **Tools** first. Give the file a name and select a format and sample rate. WAV offers 16- or 24-bit PCM and 32-bit float. AIFF offers 16-, 24- or 32-bit PCM. MP3 offers 128–320 kbps at 32, 44.1 or 48 kHz.

If you opened a movie, choose **Audio only** for a separate soundtrack or **Video + audio** for a single video file. The latter replaces the original soundtracks with the current edited track. Choose MP4 with AAC, MOV with 16- or 24-bit PCM or 32-bit float, or WebM with Opus. The sample rate, bit rate, bit depth and channel choices control the soundtrack.

For a stereo recording, keep both channels or export **Left**, **Right**, **Mid** (L + R)/2 or **Side** (L − R)/2 as a mono file. Change the channel and file name to export another stem.

| Export range | What you hear |
| --- | --- |
| Entire recording | The active recording with all applied edits |
| Selected time ranges | All frequencies during the selected intervals |
| Selected regions only | Only the time and frequency shapes you drew, including brush and lasso strokes |
| Inverted selection | Sound outside the drawn regions, with the same timing as playback Invert |

**Selected time ranges** and **Selected regions only** join intervals in time order, skip gaps and include overlaps once. For example, **Frequency** spans the full recording. Choose **Selected regions only** to isolate that band. A **Time** selection includes all frequencies, so its two selection exports sound the same. Spectral isolation uses finite FFT windows, so very close frequencies can overlap.

For **Inverted selection**, time-only masks join the remaining intervals. A frequency or freehand mask normally preserves the entire duration, subtracting only the isolated sound. **One loop pass** renders the loop once, skipping gaps. **Use preview gain edges** uses the current taper. These choices follow the active monitor when you open **Export**. The export keeps the source playback speed and level, before the listening volume control.

For **Video + audio**, the picture follows the same intervals as the sound. **Selected regions only** also isolates the selected frequencies in the soundtrack. Xpectrum copies compatible full-length video streams when their timing matches. Cuts and format changes can require re-encoding, which depends on the browser’s WebCodecs support for the source and destination. If a codec is unavailable, try a different format or **Audio only**.

Choose **Export** to download a copy. If the browser blocks the automatic download, tap **Download again**. Use WAV or AIFF for exact sample lengths. Compressed audio can include a short encoder delay or padding. WAV and AIFF files must fit within the 4 GB container limit.

## Opening videos

Choose **Open → Open files** and select a video. Xpectrum opens the main playable soundtrack automatically. On a video with several soundtracks, use **Audio track** above the workspace to switch languages or mixes. Export your edits before switching. The original video stays on your device and is unchanged.

A floating picture follows the audio in **Editor** and **Meters**, including seeks, pauses, and jumps between selected loop intervals. Drag the picture, resize from either bottom corner, or pinch with two fingers. Double-click the grip to reset. Keyboard users can focus the grip or a resize handle and use the arrow keys, Shift for larger steps, Home to reset, and Escape to hide. Use **Video** beside **Open another** to hide or restore the picture. Hiding it releases the video decoder.

Common inputs include MOV and MP4 from iPhone and iPad, M4V, WebM, MKV, AVI and camera transport streams. The browser must be able to decode the audio codec. See [format support and memory use](docs/METERING.md#opening-a-file) for details.

## Moving and copying a selection

1. In **Editor → Edit**, use **Manual** mode and draw one or more regions. **Waveform only** selects a time range across all frequencies. As soon as any spectrogram is visible you can also select with Rectangle, Frequency, Lasso or Brush.
2. Below **Apply Gain**, choose **Copy** to keep the original or **Move** to clear the source. Phones also show these actions above the plot. The blue source stays intact until you confirm.
3. Drag the green preview or tap to center it. The three positioning buttons put it before the start, at the playhead or after the end. Drag across either end to extend the recording by just the overhang. The striped area shows the extension. Any gap is filled with silence.
4. **Paste** mixes the audio with the destination. **Replace** clears just the matching destination shape before placing the audio. Both preserve gaps between separate shapes. A move clears the source first, so overlapping moves work in either direction. **Undo** reverses the entire edit in one step.

The green preview reuses the selected image while dragging. The editor updates the audio and analyzes the affected spectrogram frames when you confirm.

Time selections travel horizontally. Drag a spectral shape vertically to shift all its frequencies by the same number of Hz. The shift is limited to the available spectrum and steps by one FFT bin (about 23.4 Hz at 48 kHz). Hold Shift while dragging to keep the original frequency. Spectral isolation uses finite analysis windows, so nearby frequencies can bleed across a boundary. Full-band cuts use the exact selected samples. Paste can exceed 0 dBFS in the floating-point editor. Check levels before exporting.

| Action | Keyboard |
| --- | --- |
| Copy or start a move | Ctrl/⌘ + C or X |
| Nudge in time or frequency | Left/right by about 1 ms, up/down by one bin. Hold Shift for 10× steps |
| Place before the start or after the end | Home or End |
| Mix or replace at the preview | Enter or Shift + Enter |
| Paste or replace at the playhead when the preview hasn't moved | Ctrl/⌘ + V or Ctrl/⌘ + Shift + V |
| Cancel without changing audio | Escape |

After placing audio, repeat the paste shortcut at a new playhead position to use the same source again. The clipboard stays inside Xpectrum for the current recording. Selection edits affect the soundtrack of a video. When an edit extends its duration, the picture holds the first or last frame through the added time.

## Listening to a selection

Draw a selection in **Editor** to reveal **Solo** and **Invert** beside the playback controls. Choose a mode before pressing Play or switch while listening. Tap the active button again to hear the full mix. Clearing the selection or switching recordings also releases the mode.

- **Solo** plays the selected sound once, skipping gaps and stopping at the end of the last region. It uses the same isolation as **Selected regions only** before export conversion. Turn on **Loop** to repeat.
- **Invert** plays the original audio with the selected sound subtracted. With **Loop** on, it repeats the same intervals so you can compare the frequencies inside and outside a shape. For time-only selections, it plays the remaining intervals. Inverting a selection that covers the entire recording in time and frequency leaves silence.
- To check a gain edit, enable **Preview gain edges** below **Edge hardness** while Solo or Invert is on. Solo then plays the part the gain control will affect, including the tapered edges. Invert plays what remains. The preview follows hardness as you adjust it. Use **Apply Gain** to commit the gain amount.

Use **Invert** beside **Clear** to change the selection itself. The highlighted area swaps, **Apply Gain** targets that area, and **Solo** follows it. Tap again to restore your original selection. The transport **Invert** always plays the opposite of the current edit target. **Export** opens with the corresponding range selected. You can choose another range before downloading.

With **Preview gain edges** on, amber shading shows the strength of the gain mask. Lighter edges receive less gain. At 100% hardness the mask stays sharp. Lower the hardness or zoom in to see the taper. The overlay and audition show the affected signal before the gain amount is committed.

These listening modes keep the drawn shapes and source audio intact. The active meter layer follows the audition and the other recordings remain available as references.

The buttons beside Play visit every distinct start and end in chronological order, including edges inside overlapping regions. Next wraps from the last exit to the first start, and Previous wraps in reverse. A jump to a loop exit pauses if the following sample is outside playback. Without a selection the buttons go to the start or end of the recording.

## Looping a selection

Draw a region on the spectrogram, turn on **Loop** beside the playback controls, then press **Play**. The blue brackets show the repeating intervals. With Solo and Invert off, Loop follows time only, so a narrow frequency selection still plays the full sound at those times.

Use **Add to selection** (**Add** on phones) or hold Ctrl or Command while drawing another region. Separate intervals play from left to right, skipping gaps. Overlaps play once. You can change the selection while listening. **Clear** returns to a whole-file loop. Turn **Loop** off to continue past the selection. Importing new files turns it off. Switching between open recordings carries the loop across in seconds.

## Touch controls

Open Xpectrum over HTTPS on your phone so the browser can load the audio worklet. Choose **Open**, then use the playback controls at the bottom.

- Tap the spectrogram to seek. Drag with one finger to draw with the selected tool. **Box** selects a rectangle and **Freq** selects a frequency band.
- Pinch to zoom the time axis. Slide two fingers together to pan. Adding a second finger cancels the current stroke without applying gain or removing a previous selection.
- Tap **Fit** to see the entire file again, or **Clear** to discard the selection.
- Open **Tools** for gain, brush size, undo and redo, fingerprinting, and export. Tap **Tools** again to return to the canvas.

## Meters

From Console, switch to **Meters** and choose Master, a channel, a bus, an aux or an active recording input. The mix keeps playing while you inspect it. From Editor, Meters follows your current audio and comparison choices.

Choose **Meters** to see the signal before the playback volume control. Drag a meter’s title to preview its placement. Drop onto the upper or lower half of another chart to stack two meters within the row. Drag the lower-right corner to resize continuously. Green guides show alignment with neighboring cards. See [arranging meters](docs/METERING.md#arranging-meters). Open **Configure** to add, remove or restore meters. The browser saves the layout locally.

The **Pitch** meter shows the current notes in blue and recent changes in gray. Choose **Single note** in its settings for a tuner or **Chords** to estimate up to six simultaneous pitches. Pause to inspect a chord, change the A4 reference or switch between sharps and flats.

If room hum appears as an extra note, open the **Pitch** sliders. With just the background audible, set **Noise gate** a few dB above **Strongest tone** and choose **Apply**. The [gate](docs/METERING.md#keeping-background-hum-off-the-staff) defaults to −54 dBFS. Lower it for quieter notes or switch it off.

With no file open, choose **Share audio** and turn on audio in the browser's sharing prompt. Available sources depend on the OS and browser. iOS Safari cannot capture playback from other apps. Choose **Microphone** for a live external input or open a recording in Files.

On phones and tablets, **Play** requests media playback where supported. Opening a file and playing it in either view requires no microphone access. See [mobile playback](docs/METERING.md#playback-on-phones-and-tablets) for audio routing and [audio formats and metering](docs/METERING.md) for supported WAV variants, memory use and meter definitions.

## Current Limitations

- Recording requires HTTPS or localhost, microphone permission and AudioWorklet. Device selection and available channel pairs depend on the browser. Console mixes to stereo and includes its own MIDI instruments and effects. External plug-ins are unsupported.
- Editing is mono or stereo. Supported multichannel WAVs and surround soundtracks with up to eight channels are mixed to stereo. There is no fixed file-size cap. Support for compressed formats depends on the browser.
- Decoding and full-track operations still scale with the length of the recording. Large files and long histories can exhaust browser memory, especially on phones.
- Watermark robustness is experimental and should be validated for your target audio workflow.
- Browsers that disable WebAssembly SIMD or dedicated workers use slower fallback paths.

## Documentation

- [Recording and Console](docs/CONSOLE.md)
- [Audio formats and metering](docs/METERING.md)
- [Browser performance and benchmarks](docs/PERFORMANCE.md)
- [Audio engine and reproducible kernel build](dsp/README.md)
- [Design System](docs/DESIGN.md)
- [Implementation Plan](docs/IMPLEMENTATION_PLAN.md)

## Contributing

Contributions are welcome. For larger changes, open an issue or discussion first so the approach can be aligned with the project direction.

Before submitting a pull request, please run:

```bash
npm run lint
npm run build
npm run test:selection
npm run test:watermark
npm run test:dsp
npm run test:audio
```

## License

Xpectrum is released under the [MIT License](LICENSE).
