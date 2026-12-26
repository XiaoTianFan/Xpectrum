# Console instruments

Choose **Console → + → Instrument** from the top of the track list. Choose **Synthesizer** or [**Sampler**](SAMPLER.md), then pick a preset, channel format and track count. The first instrument opens in the piano roll below the timeline. Open the instrument from the preset button in **Mixer** or **Piano roll**, or from the instrument card in **Inserts**.

## Play and record

- **Keys** beside **Mixer**, **Piano roll** and **Inserts** shows or hides the keyboard or percussion pads. It stays open as you switch panes on an instrument track. Tap individual notes, drag one finger between keys or play a chord with several fingers. The piano roll’s left column also plays notes. **Sustain** holds released notes. Choose **MIDI → All live notes off** to silence live keys.
- Drag the grip between the octave buttons and **Typing** upward to enlarge the keys or downward to make room for the active pane. Double-click, double-tap or press Enter on the grip to reset. If the lower pane is too short, expand the lower pane first.
- Slide two fingers together horizontally on the keys or hold the right mouse button and drag sideways. Drag left to reach higher pitches and right to reach lower ones. The keys stay at the position you leave them. The arrows still shift by one octave. Drum pads use the arrows to change ranges.
- With **Typing** enabled, **A W S E D F T G Y H U J K O L P** play consecutive semitones. **Z** and **X** shift the octave. Typing keys take precedence over single-letter Console shortcuts while the keys, piano roll or instrument panel are active. Turn Typing off to restore those shortcuts. Text and number entry are unaffected.
- In the synthesizer, drag **Pitch** or **Mod** vertically while playing on-screen or typing keys. Pitch bends by up to two semitones and springs back when released. Mod holds the CC1 value until you change it, double-tap it or close the panel. Focus either wheel and use the arrows for small changes, Page Up or Page Down for larger steps, and Enter to reset. The wheels affect local keys independently of external MIDI channels. Start a take before opening the synthesizer to record wheel gestures with the notes.
- Right-click or hold either wheel to automate its **offset**. The **Bend ±** and **Mod ±** knobs in Motion set the same offsets. The wheel shows your live input, and the thin green mark shows that input with the offset. Each synth voice adds the offset to its own live or recorded wheel value, limited to ±2 semitones or 0–127 for modulation. This works on generated notes too. Disabling the lane restores its manual offset. The take and any attached MIDI expression stay intact. To hear these changes outside Xpectrum, export audio. MIDI export preserves the recorded expression.
- **MIDI → Connect MIDI input** requests access to an external keyboard. Choose a port and one channel or all channels. On browsers without Web MIDI, **Open playable keys** and MIDI file import remain available. Web MIDI requires browser support and a secure context. The app never requests SysEx.
- Press **Record** in the roll, the red transport button or **R**. Play and stop. New notes are added over existing notes. Undo removes the take in one step. A take can begin on an empty track and extend beyond the arrangement. Recording ignores the playback loop and audio punch range. The transport’s pause behavior determines whether the red control returns to the take start.
- A hardware performance captures note onset, velocity, duration, sustain pedal, pitch wheel (±2 semitones) and CC1 modulation. Sustain extends note durations. **Wheel vib** sets the CC1 vibrato range from 0 to 200 cents. A matrix route can use the same wheel for other gestures. The white line on wider notes shows pitch wheel movement. An amber strip shows modulation depth. Program changes, aftertouch, RPN bend ranges and other MIDI controllers are outside the recorded event set.

MIDI recording uses the Console audio clock and never opens a microphone. Instrument monitoring passes through the selected channel and its downstream routing, inserts and output device. Muting, soloing another track or listening to an edited return can silence the live instrument. Choose the live instrument in Channel to hear note edits again. Disconnect the MIDI port or leave the Console workspace to stop listening.

## Edit notes

Draw on empty grid space and drag to set length. Drag a note to move it in pitch and time, or drag its right edge to resize it. **Select** draws a marquee. Shift adds to the selection. Use **Erase**, right-click or Delete to remove notes. Use **Pan** to move the viewport, pinch to zoom, or use the wheel to scroll. Shift-wheel scrolls horizontally. Ctrl or Command with the wheel zooms horizontally. Add Shift for row height. The arrow-pair button changes the plus and minus buttons to vertical zoom.

The ruler seeks in bars and beats using the session tempo. Snap includes straight and triplet divisions, with Alt to bypass. **Quantize** aligns selected note starts to the grid while preserving durations. With nothing selected it affects the entire instrument. Velocity controls the selected notes and the default for new notes. Turn on the velocity lane to drag the individual bars.

With the note grid focused, these shortcuts operate on notes.

| Action                                              | Keys                            |
| --------------------------------------------------- | ------------------------------- |
| Select all, copy, cut, paste at playhead, duplicate | Ctrl or Command + A, C, X, V, D |
| Move in time or pitch                               | Left, Right, Up, Down           |
| Change length                                       | Shift + Left or Right           |
| Transpose by octaves                                | Shift + Up or Down              |
| Quantize                                            | Q                               |
| Deselect                                            | Escape                          |

The arrangement shows one MIDI block per instrument. Drag it to move the complete part, or tap to reopen the roll. Console region editing can split notes across a selection. A split retains the wheel state where the new note starts. Time stretching retimes gestures together with their note durations.

## Shape a sound

The synthesizer contains 56 original presets, including 16 in **Signature**. All run locally without sample downloads or plug-ins. The acoustic presets use synthesis to approximate playing techniques and resonances. The kits use General MIDI percussion pitches 35–81, with pitched percussion outside that range.

Try **Concert piano** at several velocities to hear the changing hammer brightness. Hold a chord on **Night ferry** for a slowly moving notch and stereo image. On **Carbon ink**, move the modulation wheel to blend a bright wire spectrum into the bass. **Resin kit** and **Tin roof kit** put membrane and plate resonances behind the drum sounds.

All seven sections are on one surface with playable keys or pads. On smaller screens, use **Go to** to scroll to a section. Drag a knob vertically, hold Shift for finer movement or type in the value below it. Arrow keys adjust a focused knob. Double-click or double-tap a control to restore that value from the selected preset. **Reset** restores the full patch and leaves notes and automation intact.

| Section | Controls and displays |
| --- | --- |
| Oscillators | Pick from 17 spectra for A, B and the morph target. **A morph** blends phase-aligned harmonic tables. The third trace shows the blend. B has its own interval and fine tuning. **Ring** multiplies A by a sine at B’s frequency. **Unison** adds a symmetric detuned pair and **Sub** adds a sine one octave below A. |
| Resonator | Raise **Body** to blend in eight damped modes. Choose hammered, plucked or bowed string, bar, bell, membrane, pipe or plate. Strike position changes which modes are excited. Stiffness stretches the upper partials. Damping controls their decay relative to the fundamental. The chart shows initial levels with the portion remaining after 300 ms in the darker color. Noise has its own level, decay and color. |
| Filter | Choose low pass, band pass, high pass, notch or off. Drag the plot horizontally for cutoff and vertically for resonance. The solid line is the base response. The dashed curve includes key, velocity and the amplitude envelope at its peak. Matrix contributions are excluded. **Drive** soft-clips the input before filtering and can be used with the filter off. **Pitch env** and its decay shape the initial pitch sweep. |
| Voice | Set output, pitch, width, velocity response, polyphony, percussion map, FM depth, ratio and decay, and pitch drift. A zero FM decay holds the modulation. The preview shows 16 ms from the two channels of a single voice just after attack, normalized for readability, before channel effects. A mono track folds the stereo result down in the strip. |
| Envelopes | Adjust attack, decay, sustain and release for **Amp** and **Mod**. The plots compress stage widths for clarity. Amp determines how long the voice lives. The independent Mod envelope can move any matrix destination while the voice sounds. |
| Motion | Choose separate waveforms and rates for two low-frequency oscillators. LFO 1 supplies vibrato and tremolo. Its fade-in delays full intensity. Both LFOs can drive matrix routes. Random holds a value for a cycle. Smooth random interpolates between seeded values. |
| Modulation matrix | Choose up to four source–destination pairs. Drag depth left for negative modulation or right for positive. Center bypasses the route. Multiple routes can drive the same destination. |

Matrix sources include both LFOs, the two envelopes, velocity, key, modulation wheel and a repeatable per-note random value. At full depth, a full-scale source can change pitch by 12 semitones, cutoff by 72 semitones, resonance by 7.5 Q, FM by 8 or drive by 30 dB. Other routes move pan, volume, morph, oscillator mix, body, noise and unison by up to 100 percentage points. Destinations respect their limits. A route to cutoff or resonance needs an active filter.

Each of the 52 continuous and 17 discrete controls has a curve icon that opens its Console automation lane. A highlighted icon marks a lane with points. Automated controls follow the playhead. Right-click, long-press, or use Shift+F10 to [disable or resume a lane](CONSOLE-MIXER.md#automate-a-mix) and keep its points. This works on locked controls too. If the channel plays an audio version edited in the Editor, choose **Use live MIDI and automate** to hear the instrument again. Undo returns to the edited audio. **Automation** on the wider layout hides or shows the remaining shortcuts. Earlier session files retain their saved values and start with the added layers silent. Resetting an older patch loads the current factory sound.

## Save and exchange

A local **.xpectrum** session stores the complete patch, editable notes, per-note expression and automation. A mixer template retains the patch and drops the performance. Hardware port IDs and permissions are never stored.

**MIDI → Import .mid** merges Standard MIDI File types 0 and 1 into the selected instrument. Choose track start or playhead. Tempo changes and SMPTE timing are converted to absolute seconds. All source tracks play through the selected patch. **Export .mid** writes the entire instrument as a type 0 file using the current project tempo, with drum kits on MIDI channel 10. Independent gestures and overlapping unisons use spare melodic channels. The exporter reports when an arrangement needs more independent channels than MIDI 1 can express. Use a session to preserve exact timing, patch state and routing, or Mixdown to save the sound.

Import is bounded to 8 MB per MIDI file. Each instrument accepts up to 50,000 notes and 65,536 expression points, subject to the session manifest size limit. Changing project BPM changes the grid and MIDI export tempo. Existing note positions remain in seconds.

## Rendering and verification

The playback AudioWorklet, stopped-key monitor and offline mixer share a deterministic synthesizer. The worklet acknowledges key and controller events on its render clock. A take is committed once at stop. Wavetable mipmaps suppress harmonics above the sample-rate limit, and FM depth is constrained at high pitches. Voices have separate filter states per channel, deterministic noise and bounded polyphony up to 32. Continuous modulation uses a fixed control grid independent of callback size. Selector automation takes effect on the event frame with short de-click ramps. Arbitrary transport seeks reconstruct active voices with a bounded warm-up. Oscillator phase and filter state after a seek through prior modulation can differ from continuous playback.

The resonator sums parallel modes with independent phase and decay. For a stiff string, partial $n$ uses the frequency ratio $n\sqrt{(1+B n^2)/(1+B)}$, keeping the fundamental at the played pitch. Strike position weights the string modes by their displacement at the contact point. The other materials use designed frequency and decay profiles. Modes fade out near Nyquist. The drive stage uses a first-order antiderivative of a cubic transfer curve to reduce aliasing. The engine reserves only the optional layers that the patch or its automation can reach.

Run `node --import tsx --test src/lib/console/instrument.test.ts src/lib/console/synthAdvanced.test.ts src/lib/console/midiFile.test.ts` for synthesis, session, timing and MIDI tests. After a production build, run `node --test scripts/console-instrument.test.mjs scripts/console-synth.test.mjs` to exercise the real browser worklet, input permission boundary, MIDI and session downloads, restoration, keyboard performance, touch controls and automation navigation.

### Design references

The synthesis design draws on Julius O. Smith’s [modal representation](https://www.dsprelated.com/freebooks/pasp/Modal_Representation.html), [stiff string](https://www.dsprelated.com/freebooks/pasp/Stiff_String.html) and [piano synthesis](https://www.dsprelated.com/freebooks/pasp/Piano_Synthesis.html) chapters. The voice architecture uses original tables, material profiles and patches. The drive stage follows the antiderivative method discussed by Martin Holters in [Antiderivative Antialiasing for Stateful Systems](https://doi.org/10.3390/app10010020). This approach can soften the highest frequencies. Zero drive bypasses it completely.

The modulation and panel design draws on [Ableton Live Wavetable](https://www.ableton.com/en/live-manual/12/live-instrument-reference/), [Vital](https://vital.audio/), [Serum 2](https://xferrecords.com/products/serum-2), [Pigments](https://www.arturia.com/products/software-instruments/pigments/overview) and [Phase Plant](https://kilohearts.com/products/phase_plant).

Implementation references include [Web MIDI](https://www.w3.org/TR/webmidi/), [MIDI 1.0 messages](https://midi.org/summary-of-midi-1-0-messages), [Standard MIDI Files](https://midi.org/standard-midi-files-specification) and [Web Audio](https://www.w3.org/TR/webaudio-1.1/).
