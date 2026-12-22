# Console instruments

Choose **Console → + → Instrument** from the top of the track list. Pick a preset, channel format and track count. The first instrument opens in the piano roll below the timeline. Select an instrument and use **Mixer** or **Piano roll** to switch the lower pane. The preset button in either pane opens the synthesizer.

## Play and record

- **Keys** shows or hides the playable keyboard or percussion pads. Tap individual notes, drag one finger between keys or play a chord with several fingers. The piano roll’s left column also plays notes. **Sustain** holds released notes. Choose **MIDI → All live notes off** to silence live keys.
- Drag the grip between the octave buttons and **Typing** upward to enlarge the keys or downward to reveal more notes in the roll. Double-click, double-tap or press Enter on the grip to reset. If the lower pane is too short, expand the piano roll first.
- Slide two fingers together horizontally on the keys or hold the right mouse button and drag sideways. Drag left to reach higher pitches and right to reach lower ones. The keys stay at the position you leave them. The arrows still shift by one octave. Drum pads use the arrows to change ranges.
- With **Typing** enabled, **A W S E D F T G Y H U J K O L P** play consecutive semitones. **Z** and **X** shift the octave. Typing keys take precedence over single-letter Console shortcuts while the roll or synthesizer is active. Turn Typing off to restore those shortcuts. Text and number entry are unaffected.
- **MIDI → Connect MIDI input** requests access to an external keyboard. Choose a port and one channel or all channels. On browsers without Web MIDI, **Open playable keys** and MIDI file import remain available. Web MIDI requires browser support and a secure context. The app never requests SysEx.
- Press **Record** in the roll, the red transport button or **R**. Play and stop. New notes are added over existing notes. Undo removes the take in one step. A take can begin on an empty track and extend beyond the arrangement. Recording ignores the playback loop and audio punch range. The transport’s pause behavior determines whether the red control returns to the take start.
- A hardware performance captures note onset, velocity, duration, sustain pedal, pitch wheel (±2 semitones) and CC1 modulation. Sustain extends note durations. CC1 adds up to one semitone of vibrato at the patch’s LFO rate. The white line on wider notes shows pitch wheel movement. An amber strip shows modulation depth. Program changes, aftertouch, RPN bend ranges and other MIDI controllers are outside the recorded event set.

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

The built-in synth has 35 original presets across keys, strings, winds and brass, mallets and bells, bass, leads, pads, and percussion. These are synthesized interpretations of instruments. They require no downloaded samples or plug-ins. The studio and electronic kits use General MIDI percussion pitches 35–81, with pitched percussion outside that range.

- **Voice** blends two oscillators with 12 waveform choices, interval, fine tuning, pitch, stereo spread, velocity response, output, polyphony and percussion mapping. A mono track folds the stereo result down in the channel strip.
- **Envelope** shapes attack, decay, sustain and release, plus a low-pass, high-pass or band-pass filter with resonance, keyboard tracking and envelope depth.
- **Modulation** sets FM depth, ratio and decay, noise and its decay, a pitch sweep, and LFO speed, vibrato and tremolo. A zero FM or noise decay keeps that layer active.
- The wave display renders the active key at a fixed velocity just after attack. The amplitude graphic illustrates the envelope with compressed stage widths. **Reset** restores the selected factory patch without changing notes. Automated parameters follow their Console automation lanes.

## Save and exchange

A local **.xpectrum** session stores the complete patch, editable notes, per-note expression and automation. A mixer template retains the patch and drops the performance. Hardware port IDs and permissions are never stored.

**MIDI → Import .mid** merges Standard MIDI File types 0 and 1 into the selected instrument. Choose track start or playhead. Tempo changes and SMPTE timing are converted to absolute seconds. All source tracks play through the selected patch. **Export .mid** writes the entire instrument as a type 0 file using the current project tempo, with drum kits on MIDI channel 10. Independent gestures and overlapping unisons use spare melodic channels. The exporter reports when an arrangement needs more independent channels than MIDI 1 can express. Use a session to preserve exact timing, patch state and routing, or Mixdown to save the sound.

Import is bounded to 8 MB per MIDI file. Each instrument accepts up to 50,000 notes and 65,536 expression points, subject to the session manifest size limit. Changing project BPM changes the grid and MIDI export tempo. Existing note positions remain in seconds.

## Rendering and verification

The playback AudioWorklet, stopped-key monitor and offline mixer share a deterministic synthesizer. The worklet acknowledges key and controller events on its render clock. A take is committed once at stop. Wavetable mipmaps suppress harmonics above the sample-rate limit, and FM depth is constrained at high pitches. Voices have separate filter states per channel, deterministic noise and bounded polyphony up to 32. Continuous modulation uses a fixed control grid independent of callback size. Selector automation takes effect on the event frame with short de-click ramps. Arbitrary transport seeks reconstruct active voices with a bounded warm-up. Oscillator phase and filter state after a seek through prior modulation can differ from continuous playback.

Run `node --import tsx --test src/lib/console/instrument.test.ts src/lib/console/midiFile.test.ts` for synthesis, session, timing and MIDI tests. After a production build, run `node --test scripts/console-instrument.test.mjs` to exercise the real browser worklet, input permission boundary, MIDI and session downloads, restoration, keyboard performance and touch fallback with a virtual MIDI device.

Implementation references include [Web MIDI](https://www.w3.org/TR/webmidi/), [MIDI 1.0 messages](https://midi.org/summary-of-midi-1-0-messages), [Standard MIDI Files](https://midi.org/standard-midi-files-specification) and [Web Audio](https://www.w3.org/TR/webaudio-1.1/).
