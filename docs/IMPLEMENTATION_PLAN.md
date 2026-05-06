# Xpectrum Implementation Plan

## Purpose

Xpectrum is a one-page, full-viewport web app for spectrogram-centered audio work. The first production target has two major features:

1. Manual spectrogram editing, where users select time/frequency regions and apply gain changes directly to the audio's STFT data.
2. Spectrogram-based audio imprinting/watermarking, where users generate, embed, and detect provenance marks that are carried inside the audio itself.

The current implementation already prototypes the main workspace, audio upload, spectrogram rendering, selection overlays, gain application, playback state, and WAV export. This plan maps the phases needed to turn that prototype into a coherent, extensible app.

## Current Project State

### Stack

- Vite 6, React 19, TypeScript, Tailwind CSS 4.
- Zustand for app state.
- Web Audio API for decoding, playback, gain output, and `AudioBuffer` creation.
- Custom FFT/STFT/ISTFT implementation in `src/lib/fft.ts`.
- Current docs include `docs/DESIGN.md` and `docs/ref.html`.

### Existing App Structure

- `src/App.tsx` defines the fixed full-viewport layout: header, left panel, spectrogram workspace, footer.
- `src/components/Header.tsx` handles upload and spectrogram generation.
- `src/components/LeftPanel.tsx` contains Edit/Fingerprint tabs, selection tools, brush size UI, edit mode toggle, gain slider, apply button, and save button.
- `src/components/SpectrogramCanvas.tsx` renders the spectrogram image, axes, selection overlays, drawing interactions, and playhead.
- `src/components/Footer.tsx` renders transport controls and volume.
- `src/store.ts` stores active tool, tab, edit mode, gain, selections, audio history, play state, playhead progress, volume, and processing state.
- `src/lib/audioEngine.ts` decodes audio, produces STFT data, renders the spectrogram image, rasterizes selections into masks, applies gain to STFT bins, and rebuilds audio.
- `src/lib/useAudioPlayback.ts` handles playback and playhead updates.
- `src/lib/exportAudio.ts` exports the current buffer as `.wav`.

### Known Prototype Gaps

- `Footer.tsx` expects `togglePlayback`, but `store.ts` currently exposes only `setIsPlaying`. This will fail type checking once dependencies are installed.
- `npm run lint` currently cannot execute because local dependencies are not installed; `tsc` is unavailable in `node_modules`.
- Spectrogram display is currently an image generated from STFT data, not an interactive canvas rendering pipeline. That is acceptable for the prototype, but future editing, overlays, and watermark visualization will benefit from a dedicated rendering model.
- Audio processing is on the main thread. Larger files will block UI during STFT, mask rasterization, ISTFT, and spectrogram regeneration.
- Audio is simplified to the first channel during STFT processing, then rebuilt as a mono buffer. This conflicts with the v1 decision to support both mono and stereo files, so the processing/export pipeline must preserve channel count for those formats.
- Selection state, audio history, and operation history are partially coupled. Undo/redo works at the audio-state level, but the app needs clearer command semantics before watermark operations are added.
- Selection drawing is mouse-only. Pointer events should replace mouse events for stylus/touch compatibility and better capture behavior.
- Time/frequency axis labels are static approximations. They should derive from the actual duration, sample rate, FFT size, and frequency scale.
- The Fingerprint tab is a placeholder.

## Product Requirements Summary

### Global Layout

- Single-page app.
- Full viewport.
- No page-level horizontal or vertical scrolling.
- Left full-height panel with two tabs:
  - Edit.
  - Fingerprint.
- Persistent save audio button at the bottom of the left panel, below tab content.
- Main spectrogram workspace fills remaining area.
- Footer/transport area sits below the spectrogram.
- Footer includes:
  - Jump to beginning of selection.
  - Play/pause toggle.
  - Jump to end of selection.
  - Volume control on the right.
- Playback renders a vertical cursor over the spectrogram.
- Accept and support only mono and stereo audio files.
- Refuse files with more than two channels and show a friendly reminder that v1 supports mono and stereo only.

### Manual Editing

- Edit tab includes selection tools and edit mode controls.
- Selection tools:
  - Free rectangle.
  - Time selection across full frequency range.
  - Frequency range selection across full time range.
  - Lasso selection.
  - Brush selection with expandable brush-size slider and visual indicator.
- Holding Ctrl/Cmd while selecting adds multiple selections.
- Clicking elsewhere in the app deselects the active tool.
- With no active tool, clicking the spectrogram clears all selections.
- Tiny clicks with rectangle, time, or frequency tools deselect the active tool instead of creating a selection.
- Do not add a dedicated clear-selection button in the Edit tab; rely on the click-to-clear interaction.
- Edit modes:
  - Manual apply: user selects areas, chooses gain, then clicks Apply.
  - Instant apply: once an area is selected, the chosen gain is applied immediately and the selection is cleared.
- Gain slider:
  - Horizontal.
  - `0 dB` centered.
  - Negative gain to the left.
  - Positive gain to the right.
- Undo/redo:
  - Ctrl/Cmd+Z undo.
  - Ctrl/Cmd+Y redo.
  - Ctrl/Cmd+Shift+Z redo should remain supported as a common convention.

### Fingerprint/Watermark

- Placeholder UI for now.
- Future feature area must support:
  - Watermark generation.
  - Watermark embedding/imprinting into spectrogram/audio data.
  - Watermark detection from an audio file.
  - Embedded provenance/file ID metadata carried by the watermark payload.
- The architecture must not depend on local acoustic fingerprint indexes, catalog storage, or database-backed matching. Detection should operate from the uploaded audio plus the required detector configuration, such as a secret key and algorithm parameters.

## Target Architecture

### Confirmed Client-Only Runtime Direction

The app can remain a single-page, client-only React/Vite application while using Rust for the core DSP engine through WebAssembly.

Confirmed integration model:

- Rust DSP code compiles to WebAssembly.
- `wasm-bindgen`/`wasm-pack` generates JavaScript and TypeScript bindings.
- Vite can bundle or serve the generated `.wasm` asset as part of the same client app.
- React and TypeScript call the generated bindings through an engine-controller layer.
- The browser remains the only runtime for normal use; no server is required for audio processing, rendering, playback, editing, export, or future watermarking.

The main implication is build complexity, not deployment complexity. The project will need a Rust toolchain for development and CI builds, but the shipped app is still static client assets: HTML, JS, CSS, and `.wasm`.

### Destination Architecture

The destination architecture is:

```text
React UI / Zustand
  |
Engine Controller
  |
Worker Pool
  |
Rust WASM DSP Engine
  |-- decode-ready PCM ingestion
  |-- mono/stereo STFT
  |-- spectral editing
  |-- mask application
  |-- dirty chunk resynthesis
  |-- future watermark generation/embed/detect
  |
GPU Spectrogram Renderer
  |-- WebGL2 baseline
  |-- WebGPU-capable abstraction later
  |-- tiled textures
  |-- shader color mapping
  |-- preview overlays
  |
AudioWorklet Playback
  |-- sample-accurate clock
  |-- low-latency playback cursor
  |-- chunked edited PCM playback
  |-- future live edit audition path
```

This architecture treats editable spectral data as the source of truth. The waveform buffer, spectrogram visualization, export file, and future watermark operations are derived from that spectral state.

```text
Editable spectral state
  -> spectrogram texture tiles
  -> resynthesized PCM chunks
  -> AudioWorklet playback
  -> WAV export
  -> watermark embedding/detection
```

### Core Technology Decisions

- Keep React, TypeScript, Vite, Tailwind, and Zustand for the application shell.
- Replace the prototype custom TypeScript FFT path with a Rust WASM DSP crate.
- Use a Worker or Worker Pool as the normal execution host for heavy DSP calls.
- Use WebGL2 as the first serious spectrogram renderer because it is mature and broadly available.
- Create a renderer abstraction that can support WebGPU later for compute-heavy visualization or larger-scale texture workflows.
- Use AudioWorklet for playback timing and low-latency custom audio processing.
- Design SharedArrayBuffer support as an optional acceleration path once the app is served with COOP/COEP cross-origin isolation headers.

### Why This Is Not a Disposable Architecture

This approach is heavier than the prototype, but it avoids building around limitations we already know we will outgrow:

- TypeScript FFT loops are easy to start with but weak as the permanent DSP core.
- PNG data URLs are not a suitable permanent spectrogram backing store.
- Full-buffer resynthesis after every edit will not feel real time on longer files.
- Main-thread processing will fight React interaction and canvas rendering.

The WASM/GPU/AudioWorklet split lets the app scale from manual gain edits to larger files, high-density rendering, low-latency playback, and future watermarking without changing the basic ownership model.

### State Model

Split state into explicit domains:

- `workspace`: active tab, active tool, layout mode, processing status, user notifications.
- `audioDocument`: original file metadata, decoded audio, current editable buffer, STFT representation, spectrogram render data.
- `selection`: active selection draft, committed selections, selection add/replace behavior, selection bounds in normalized time/frequency coordinates.
- `editing`: gain value, edit mode, command history, undo/redo stack.
- `playback`: playing state, cursor time, selected-region playback bounds, volume, current source node lifecycle.
- `fingerprint`: watermark payload, secret/key material, algorithm config, generated mask/mark preview, embed/detect results, and detection confidence.

For the first implementation pass this can remain one Zustand store, but the store should be reorganized into slices or at least grouped action sections so the audio pipeline is not tangled with UI state.

### Audio Data Model

Introduce a stable `AudioDocument` model:

```ts
interface AudioDocument {
  id: string;
  sourceFileName: string;
  sampleRate: number;
  channels: number;
  duration: number;
  originalBuffer: AudioBuffer;
  currentBuffer: AudioBuffer;
  analysis: SpectralAnalysis;
}

interface SpectralAnalysis {
  windowSize: number;
  hopSize: number;
  frames: number;
  bins: number;
  channelAnalyses: ChannelSpectralAnalysis[];
  spectrogramBitmapUrl: string;
}
```

Initial production scope must support mono and stereo files. Preserve channel count on export, and apply the same spectral edit independently per channel so stereo files do not silently collapse to mono.

The Rust WASM engine should own the editable channel data after upload. The browser can still use Web Audio for decoding in the first implementation, passing decoded `Float32Array` channel data to WASM. Later, if needed, decoding can be revisited, but editing should not depend on repeated browser-side `AudioBuffer` transformations.

Files with more than two channels should be refused at import with a friendly reminder. Do not downmix or silently discard channels.

### Selection Model

Normalize all selections into reusable masks over the STFT grid:

```ts
type SelectionKind = 'rectangle' | 'time' | 'frequency' | 'lasso' | 'brush';

interface SelectionArea {
  id: string;
  kind: SelectionKind;
  points: NormalizedPoint[];
  bounds: NormalizedRect;
  brushSizePx?: number;
  createdAt: number;
}
```

Each tool can collect points differently, but processing should consume a single mask abstraction:

- Rect/time/frequency become filled rectangles.
- Lasso becomes a filled polygon.
- Brush becomes a stroked path with configurable width.

### Command History

Move from raw audio-history snapshots to explicit edit commands with cached results:

```ts
interface EditCommand {
  id: string;
  type: 'gain' | 'watermark-embed';
  selectionMask?: SelectionMask;
  params: Record<string, unknown>;
  beforeAnalysisId: string;
  afterAnalysisId: string;
}
```

For the near term, snapshot history is acceptable, but commands should be introduced before fingerprint embedding because watermark operations need auditable metadata and detection reproducibility.

### Rendering Model

The renderer should use a GPU-backed canvas rather than image data URLs.

Baseline renderer:

- WebGL2 canvas.
- Spectrogram intensity stored in textures.
- Long audio split into time-based tiles.
- Lower-resolution overview/mipmap tiles for zoomed-out views.
- Shader-based color mapping.
- Shader-based gain preview before destructive commit.
- Selection and playhead overlays rendered in the same coordinate system.

Future renderer:

- WebGPU implementation behind the same renderer interface if compute/render requirements justify it.
- GPU-side tile transformations and color maps where useful.

Keep selection hit-testing in normalized time/frequency coordinates so resizing never invalidates selections.

### Processing Model

Heavy processing should not run on the React thread.

Processing ownership:

- Worker pool hosts the Rust WASM module.
- WASM owns STFT/ISTFT, masks, gain application, dirty-region tracking, and future watermark algorithms.
- React sends commands and receives state summaries, progress events, dirty tile updates, and resynthesized PCM chunks.
- Use transferable `ArrayBuffer`s for large one-way data.
- Use SharedArrayBuffer only when the deployment is configured for cross-origin isolation and the latency benefit is worth the extra deployment constraint.

The React thread remains responsible for UI state, command dispatch, interaction, and rendering orchestration.

### Real-Time Editing Model

The app should support two kinds of real-time behavior.

#### Real-Time Visual Editing

Visual feedback should be immediate.

When the user draws a selection or adjusts gain:

- The selection mask appears immediately.
- The gain preview is rendered by the GPU over the selected spectrogram region.
- No full audio rebuild is required for preview.

When the edit is committed:

- WASM applies gain to affected STFT bins.
- Only affected spectrogram tiles are recomputed.
- The GPU texture updates dirty tiles.
- The preview overlay is cleared.
- The command is recorded for undo/redo.

#### Real-Time Playback

Playback should use the latest committed audio while keeping the door open for live audition.

V1 target:

- WASM resynthesizes dirty PCM chunks after each committed edit.
- AudioWorklet plays from the latest committed chunk cache.
- The playhead follows the AudioContext clock, not React timers.
- If playback reaches a chunk currently being rebuilt, the engine prioritizes that chunk or falls back to the previous committed chunk according to a documented policy.

Future live-audition target:

- Uncommitted gain previews can be auditioned during playback by streaming preview masks/chunk deltas into the AudioWorklet path.
- This is more complex and should be built only after committed-edit playback is stable.

## Implementation Phases

## Phase 0: Baseline Stabilization

Goal: make the prototype buildable, testable, and safe to iterate on.

Tasks:

- Run `npm install` to restore local dependencies.
- Fix TypeScript issues, starting with the missing `togglePlayback` action used by `Footer.tsx`.
- Rename package metadata from `react-example` to `xpectrum`.
- Remove or isolate unused AI Studio/Gemini scaffolding if not needed for this app.
- Add a basic smoke-test checklist to docs.
- Confirm app runs with `npm run dev`.
- Confirm `npm run lint` passes.
- Confirm `npm run build` passes.
- Add Rust toolchain setup notes for developers.
- Add a minimal placeholder Rust/WASM crate location, for example `engine/`, without moving production DSP into it yet.

Acceptance:

- Fresh checkout can run `npm install`, `npm run lint`, and `npm run build`.
- Upload, render spectrogram, play/pause, volume, gain apply, undo/redo, and export all function at prototype level.
- The repo has a clear path for building the WASM engine during development and production builds.

## Phase 0.5: Rust WASM Engine Scaffold

Goal: establish the permanent DSP integration path before deeper feature implementation.

Tasks:

- Create a Rust crate for the audio engine.
- Configure `wasm-bindgen`/`wasm-pack` output with TypeScript definitions.
- Add npm scripts for:
  - building the WASM engine.
  - watching/rebuilding during development if practical.
  - running app build after WASM build.
- Add a TypeScript engine-loader module that asynchronously initializes WASM.
- Add a Worker wrapper that loads the WASM module and exposes a command API.
- Add a small smoke function, for example vector gain multiplication, to verify:
  - React can call the worker.
  - Worker can call WASM.
  - Typed arrays can cross the boundary.
  - Production Vite build includes the `.wasm` asset.
- Document local requirements:
  - Rust toolchain.
  - `wasm-pack`.
  - Node dependencies.

Acceptance:

- `npm run build` includes a WASM build step or clearly documented prebuild step.
- The app can initialize the WASM engine from a browser route in dev and production builds.
- The first WASM smoke operation can round-trip through TypeScript and a Worker.

## Phase 1: Layout and Interaction Contract

Goal: lock the full-viewport editor shell so feature work has a stable surface.

Tasks:

- Ensure `html`, `body`, and `#root` are `width: 100vw`, `height: 100vh`, and `overflow: hidden`.
- Keep the header as the app-title and upload area. It is part of the single-page shell and must be accounted for in the viewport.
- Make the left panel full height of the app workspace and fixed width with responsive constraints, for example `280px-360px`, rather than `25vw` only.
- Ensure the footer is structurally below the spectrogram area, not overlapping it unless intentionally reserved with layout padding.
- Keep tab content scrollable inside the panel only if the panel controls exceed available height; page scroll must remain disabled.
- Add a click-away interaction boundary:
  - Clicking empty app chrome deselects the active tool.
  - Clicking the spectrogram with no active tool clears selections.
  - Clicking controls should not accidentally clear selections or tools.
- Replace mouse handlers with pointer handlers and pointer capture.

Acceptance:

- No body scrollbars at desktop or small laptop sizes.
- Spectrogram and footer do not overlap incoherently.
- Tool deselection and selection clearing match the requested behavior.
- Pointer drawing does not break if the cursor leaves the spectrogram while dragging.

## Phase 2: Spectrogram Workspace Foundation

Goal: make the spectrogram view accurate, responsive, and ready for editing and watermark overlays.

Tasks:

- Replace image-data-url spectrogram rendering with the GPU renderer foundation.
- Implement a WebGL2 renderer module with a narrow interface:
  - initialize canvas.
  - upload or update spectrogram tiles.
  - render viewport.
  - render selection masks/overlays.
  - render playhead.
  - render gain preview overlay.
- Define tile sizing and overview levels for long audio.
- Define a single viewport coordinate utility for converting:
  - pointer coordinates to normalized time/frequency coordinates.
  - normalized coordinates to STFT frame/bin indices.
  - STFT indices back to display coordinates.
- Generate axis labels from actual audio metadata:
  - X axis from duration.
  - Y axis from sample rate and FFT bin mapping.
- Decide frequency scale:
  - Linear is simpler and matches STFT bins.
  - Log is more perceptually useful but complicates selection-to-bin mapping.
- Add loading/progress states for upload and processing.
- Prevent selection interaction while processing.
- Add responsive redraw behavior for spectrogram and overlays.

Acceptance:

- Selections align with the same STFT bins regardless of viewport resize.
- Axis labels reflect the uploaded file.
- Playhead cursor follows actual playback time.
- Spectrogram rendering no longer depends on PNG data URLs.
- Dirty tile updates can be rendered without redrawing the entire spectrogram backing image.

## Phase 3: Selection Tool Completion

Goal: finish all requested selection tools with consistent multi-selection behavior.

Tasks:

- Rectangle tool:
  - Drag creates free rectangular area.
  - Tiny click without drag deselects the active tool.
- Time tool:
  - Drag horizontally.
  - Selection height always spans full frequency range.
  - Tiny click without drag deselects the active tool.
- Frequency tool:
  - Drag vertically.
  - Selection width always spans full time range.
  - Tiny click without drag deselects the active tool.
- Lasso tool:
  - Drag creates a free polygon.
  - Close the polygon on pointer up.
  - Ignore very small/invalid lasso paths.
- Brush tool:
  - Drag creates a stroked path.
  - Show brush preview size.
  - Store brush size with each brush selection.
- Multi-selection:
  - Without Ctrl/Cmd, a new selection replaces prior selections.
  - With Ctrl/Cmd, a new selection adds to prior selections.
- Add selection deletion affordance if needed:
  - Do not add a dedicated Edit tab clear-selection button for v1.
  - Rely on click-to-clear behavior when no active tool is selected.

Acceptance:

- All five tools produce visible overlays.
- All five tools produce masks that match their visual overlays.
- Ctrl/Cmd additive selection works consistently.
- Invalid selections are not committed.

## Phase 4: Gain Editing Pipeline

Goal: make gain edits reliable, undoable, and accurate.

Tasks:

- Implement the production `applyGainEdit` path in the Rust WASM engine.
- Create a TypeScript `applyGainEdit` command wrapper that accepts:
  - current spectral analysis.
  - selections.
  - gain in dB.
  - channel strategy.
- Convert selection geometry into masks or mask descriptors consumed by WASM.
- Apply gain to complex STFT bins while preserving phase.
- Mark affected time chunks and spectrogram tiles dirty.
- Recompute only dirty spectrogram tile intensity data where possible.
- Resynthesize only affected PCM chunks where possible.
- Ensure gain of `0 dB` does not create a history entry.
- Ensure instant mode applies once per completed selection, not repeatedly from React effect churn.
- In instant mode:
  - Apply the current gain after pointer up.
  - Clear the applied selection.
  - Keep the active tool selected unless product direction says otherwise.
- In manual mode:
  - Allow multiple selections.
  - Apply the current gain to all current selections.
  - Clear selections after applying.
- Improve history:
  - Store operation metadata, not only buffers.
  - Preserve redo stack behavior after undo plus new edit.
  - Increase or configure history depth.
- Implement clipping behavior:
  - Clamp output samples to the valid save/playback range.
  - Warn the user when clipping occurs.
  - Do not normalize automatically in v1.

Acceptance:

- Manual and instant modes match the requested behavior.
- Undo/redo accurately restores audio, spectrogram, and playhead-safe state.
- Gain masks line up with the visual selected regions.
- Repeated edits do not mutate prior history entries.
- Stereo edits preserve stereo channel count and apply the operation per channel.
- Visual committed state updates through dirty tile uploads.

## Phase 5: Playback and Selection Transport

Goal: make transport controls operate around current selection semantics.

Tasks:

- Add `togglePlayback` to store or local playback controller.
- Introduce an AudioWorklet playback node for the durable playback path.
- Feed playback from committed PCM chunks produced by the engine.
- Use the AudioContext clock as the source of truth for playhead position.
- Define "beginning/end of selection" with multiple selections as the earliest start and latest end across all current selections.
- Implement jump to beginning of selection.
- Implement jump to end of selection.
- Keep fallback behavior for no selection:
  - Jump to audio start.
  - Jump to audio end.
- Clamp playback offset when audio changes after edit.
- Stop or restart playback safely when a new buffer is committed.
- Keep volume as an output gain only, separate from destructive spectrogram gain edits.

Acceptance:

- The three transport buttons perform exactly as specified.
- Playhead remains synchronized after pause/resume, jump, edit, undo, and redo.
- Volume changes are immediate and non-destructive.
- Playback uses the latest committed chunk cache after edits.

## Phase 6: Export and File Handling

Goal: make saving predictable and preserve audio fidelity as much as the browser allows.

Tasks:

- Preserve source filename in store.
- Export default name based on source filename, for example `original-xpectrum.wav`.
- Preserve channel count for mono and stereo files.
- Refuse files with more than two channels with a friendly reminder.
- Decide whether export should always be 16-bit PCM WAV or support 24-bit/32-bit float later.
- Add user-facing disabled states:
  - No file loaded.
  - Processing in progress.
- Add basic error handling around blob creation and download.

Acceptance:

- Save button always exports the current edited audio as `.wav`.
- Export does not silently produce mono unless that is an intentional documented decision.

## Phase 7: Fingerprint Placeholder UI

Goal: create a real placeholder structure for embedded audio provenance that will not need to be thrown away.

Tasks:

- Replace the generic placeholder with grouped controls, disabled where appropriate:
  - Generate watermark.
  - Embed watermark.
  - Detect watermark.
  - Payload/file ID field.
  - Secret key field or generated key controls.
  - Strength control.
  - Frequency band control.
  - Redundancy/robustness control.
  - Detection result panel.
- Do not add local catalog indexing, hash database, or match-library controls.
- Keep controls visually consistent with the Edit tab.
- Add a `fingerprint` store slice with draft config fields, even if actions are no-op.
- Add explanatory tooltips only where labels are ambiguous; avoid large in-app instructional copy.

Acceptance:

- Fingerprint tab visually communicates the embedded watermark workflow.
- No-op controls are clearly disabled or marked as unavailable.
- Future implementation has obvious state/action attachment points.

## Phase 8: Embedded Watermark Algorithm Research Spike

Status: active direction decided; implementation still pending durable DSP engine work.

Goal: choose a practical first embedded watermarking algorithm for browser implementation. The selected algorithm must imprint provenance into the audio itself and must not require local fingerprint indexes, catalog databases, or stored reference files for detection.

Candidate approaches:

- Spread-spectrum watermarking in selected STFT bins.
- Quantization index modulation over spectral magnitudes.
- Pseudo-random spectral notch/boost pattern keyed by file ID.
- Echo hiding in time domain, visualized in spectrogram but not truly spectrogram-native. Treat this as a fallback/reference approach, not the preferred first implementation.

Evaluation criteria:

- Robustness after WAV export and common transformations.
- Audibility.
- Blind/keyed detectability from the uploaded audio without the original file, a local index, or a reference database.
- Browser performance.
- Compatibility with manual spectrogram edits.
- Ability to visualize the watermark region on the spectrogram.
- Security against casual forgery or overwriting, especially when the detector key is not available to the attacker.

Recommended first prototype:

- Keyed pseudo-random spread-spectrum or patchwork magnitude modulation over configurable time/frequency bins.
- Inputs:
  - payload/file ID.
  - secret key or generated key.
  - strength.
  - frequency band.
  - redundancy count.
  - payload coding profile, including CRC/HMAC and forward error correction.
- Embed:
  - Convert payload to a compact, versioned bitstream.
  - Add integrity/authenticity bits such as CRC plus keyed HMAC truncated to the available capacity.
  - Add forward error correction and interleaving.
  - Generate deterministic STFT window/bin pairs from the key.
  - Apply small positive/negative magnitude deltas across redundant bin pairs while preserving phase.
  - Use psychoacoustic masking heuristics to avoid low-energy exposed regions and keep the imprint inaudible.
- Detect:
  - Recompute candidate positions from key and algorithm config.
  - Estimate local bit confidence from relative magnitude patterns.
  - Aggregate evidence across windows so short excerpts, trims, and partial edits can still produce a result.
  - Decode with error correction, validate CRC/HMAC, and return detected payload, confidence, bit error rate, and match status.

Acceptance:

- A short technical decision record exists in `docs`.
- The first algorithm has clear limits and test files.
- Any chosen algorithm is designed to run in the Rust WASM engine and share the same STFT/tile/chunk infrastructure as manual editing.
- The selected design explicitly excludes passive acoustic fingerprinting databases and local catalog matching.

## Phase 9: Watermark Generation, Embedding, and Detection

Status: pending Phase 8 decision record and durable DSP engine work.

Goal: implement the first end-to-end embedded watermark workflow.

Tasks:

- Implement deterministic payload encoding/decoding.
- Implement keyed payload authentication so a forged public ID alone is not treated as trusted provenance.
- Implement watermark mask generation in STFT coordinates.
- Show watermark preview overlay on the spectrogram before embedding.
- Implement embed as an undoable `watermark-embed` command.
- Add detection path:
  - Detect against current audio.
  - Detect against newly uploaded audio.
  - Show confidence, decoded ID, bit error rate, and authentication status.
- Add collision/error handling:
  - Payload too long.
  - Audio too short.
  - Frequency range too narrow.
  - Strength likely audible.
- Add a small robustness benchmark harness:
  - WAV save/reload.
  - mild resampling.
  - light MP3/OGG-style compression where browser tooling allows it.
  - small trims/crops.
  - moderate manual spectrogram gain edits outside the embedded region.
- Add tests around deterministic generation and decode behavior.

Acceptance:

- User can generate a watermark from a file ID.
- User can embed it into the current audio.
- User can save the watermarked file.
- User can reload or upload a watermarked file and detect the ID with a confidence score.
- No local index, fingerprint database, or reference catalog is needed for the workflow.

## Phase 10: Performance, Quality, and Testing

Goal: make the app pleasant and resilient with real audio files.

Tasks:

- Keep expensive processing in the Worker-hosted Rust WASM engine.
- Benchmark WASM DSP against the prototype TypeScript DSP before removing the old path.
- Add feature detection and fallback messaging for:
  - WebAssembly.
  - WebGL2.
  - AudioWorklet.
  - SharedArrayBuffer/cross-origin isolation if enabled later.
- Add progress reporting for STFT, ISTFT, spectrogram generation, gain edits, and watermark operations.
- Add file size/duration guidance.
- Add unit tests for:
  - FFT/STFT/ISTFT round trip.
  - selection-to-mask conversion.
  - gain factor application.
  - undo/redo stack.
  - watermark encode/decode.
- Add browser smoke tests for:
  - upload.
  - selection drawing.
  - manual gain apply.
  - instant gain apply.
  - transport controls.
  - export button enabled/disabled states.
- Add renderer tests/checks for:
  - WebGL context creation.
  - nonblank spectrogram texture.
  - dirty tile update.
  - playhead rendering.
- Add visual checks for:
  - no body scrollbars.
  - no overlapping controls.
  - responsive layout at desktop and small widths.

Acceptance:

- App remains interactive during expensive operations.
- Core workflows have repeatable tests.
- UI is usable without layout breakage across target viewport sizes.

## Suggested Near-Term Milestones

### Milestone 1: Prototype Hardening

Includes phases 0-2, including the Rust WASM scaffold.

Outcome: the app builds, runs, initializes the WASM engine, uploads audio, renders an accurate GPU-backed spectrogram, and has stable layout/interaction foundations.

### Milestone 2: Manual Editing MVP

Includes phases 3-6.

Outcome: all requested selection tools, gain modes, undo/redo, playback cursor, selection transport jumps, volume, and WAV export are complete.

### Milestone 3: Fingerprint UX Skeleton

Includes phase 7.

Outcome: the Fingerprint tab has the right control structure and state model, even before the algorithm is implemented.

### Milestone 4: Watermark Prototype

Includes phases 8-9.

Outcome: generate, embed, save, reload, and detect a first embedded watermark/fingerprint without local indexing or catalog storage.

### Milestone 5: Production Readiness

Includes phase 10.

Outcome: workerized processing, stronger tests, larger-file resilience, and UI QA.

## Risks and Decisions

### Audio Channel Strategy

Current code analyzes only channel 0 and exports a mono edited buffer. This conflicts with the v1 requirement.

Decision: support mono and stereo files in v1. Preserve channel count on export, and apply spectral edits per channel.

Decision: refuse files with more than two channels. Show a friendly reminder that Xpectrum v1 supports mono and stereo only.

### Selection Clearing

Decision: tiny rectangle/time/frequency clicks deselect the active tool. The Edit tab should not include a dedicated clear-selection button in v1; clearing remains an interaction behavior when no tool is active and the user clicks the spectrogram.

### Clipping

Decision: when gain edits produce out-of-range samples, clamp to the valid save/playback range and warn the user. Do not automatically normalize in v1.

### Frequency Scale

Linear frequency mapping is simpler and directly maps to FFT bins. Log frequency mapping is more intuitive for many audio users but complicates masking.

Recommendation: start linear for MVP, then consider log display as a view option once processing is stable.

### Edit History Memory

Storing full `AudioBuffer` plus STFT arrays for every history entry can become expensive.

Recommendation: use command-based history over the WASM-owned spectral state. Keep enough cached tile/chunk data for responsive undo/redo, but avoid unbounded full-buffer snapshots.

### Main Thread Processing

The current prototype model will struggle with longer files.

Decision: heavy processing belongs in Worker-hosted WASM from the start of the durable architecture.

### Rust WASM Build Complexity

Adding Rust means developers need the Rust toolchain and `wasm-pack`, and CI must build both the JS app and the WASM crate.

Decision: accept this complexity because the DSP engine is central to the product, and the alternative TypeScript DSP path is likely to be replaced.

Mitigation:

- Keep the WASM crate narrow and well-tested.
- Keep browser bindings behind a TypeScript engine controller.
- Keep the app deployable as static assets.
- Add clear setup docs and build scripts.

### GPU Renderer Compatibility

WebGL2 is the baseline renderer target. WebGPU remains an upgrade path, not the first required renderer.

Decision: require WebGL2 for the first serious editor. If WebGL2 is unavailable, show an unsupported-browser message instead of maintaining a lower-quality permanent renderer.

### AudioWorklet Compatibility

AudioWorklet is the durable playback path for low-latency custom audio processing.

Decision: require AudioWorklet for the serious editor playback engine. The prototype `AudioBufferSourceNode` path may remain temporarily only during migration.

### Watermark Robustness

Robust watermarking is a signal-processing project by itself. A browser MVP should define success carefully.

Decision: Xpectrum will pursue embedded/imprinted watermarking only. It will not maintain a passive acoustic fingerprint index, local catalog database, or reference-file matching architecture.

Detector key decision: the first robust implementation should require a secret key or generated key material for trusted detection. Public file IDs may exist as payloads, but public IDs alone should not be treated as proof of provenance because they are easy to forge or overwrite.

Initial robustness target: WAV save/reload, mild resampling, light lossy compression, short trims, and non-overlapping manual spectrogram edits. Voice-conversion, neural codec laundering, and generative resynthesis are out of scope for the first browser MVP, but the detector should expose confidence and bit error rate so those failures are measurable.

## Deferred Questions

1. What maximum payload size should v1 support after error correction and authentication bits are included?
2. Should Xpectrum provide key export/import UX in v1, or should keys remain session-generated until a persistence model is designed?

## References

- MDN documents Rust-to-WASM packaging with `wasm-pack build --target bundler`, producing an npm-consumable package from Rust compiled to WebAssembly.
- Vite supports WebAssembly assets in browser builds and supports Worker construction patterns for client-side worker modules.
- `wasm-pack` supports bundler and web targets suitable for browser applications.
- AudioWorklet is the Web Audio API path for custom low-latency audio processing on the audio rendering thread.
- SharedArrayBuffer is available only in cross-origin isolated contexts, so it should be treated as an optional acceleration path with deployment requirements.
- WebGPU is a viable future renderer/compute target, but WebGL2 is the safer first baseline for the renderer abstraction.
