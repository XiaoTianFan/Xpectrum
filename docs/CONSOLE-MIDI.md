# MIDI devices in Console

1. Choose **Console → + → Instrument**. Play the keys in **Piano roll** or record a few notes. There is no need to record before using a generator.
2. Select **Inserts** in the lower pane. On **MIDI input**, add **Step sequencer**, **Neural melody** or **Chord generator**. Press Play. Scroll the lane horizontally to reach the synth and effects.
3. Open a device by its title for the full controls. Use its power switch to compare the result with the bypassed signal. Switch off **Recorded notes** to isolate generators while keeping the original performance. Live keys still sound.
4. To turn the result into editable notes, choose **Print … notes to new track** on MIDI input. To keep experimenting with the sound instead, choose a preset on the synth or open **Keys & modulation**.

## Signal flow

The piano roll, sequencer and melody generator can sound together. The chord generator voices their combined output and live keys. The [synthesizer](CONSOLE-INSTRUMENTS.md) turns those notes into audio. The [mixer](CONSOLE-MIXER.md) processes the audio through the channel's ordered inserts, sends and output. On audio tracks, buses, aux returns and Master, the lane starts with audio. The lower pane can always switch back to Mixer or Piano roll. Check the instrument name above the roll when viewing an audio track.

### Step sequencer

Load a starting pattern or edit the grid. Tap a cell to add a pitch. Select a hit to adjust velocity, length in steps and chance. Use the numbered header to mute a whole step while keeping its pitches. Octave arrows move the pitch window. Page arrows move along longer patterns. A pattern can have up to 64 steps and eight notes per step.

Set the subdivision, number of repeats and forward, reverse, alternating or shuffled order. **Gate** scales note lengths. Swing delays alternate steps on even subdivisions. The seed controls chance and shuffle, so returning to a passage plays the same decisions. Choose **New seed** for another take.

### Neural melody

**Start from** accepts an empty prompt, the piano roll, or the step sequence. The generator reads up to two bars of the last phrase, taking the highest sounding note at each step. Choose a root and scale. Density influences how often notes begin. Higher temperature broadens the choices. Choose **Generate variation** for another seeded phrase. Changes to your source after generation leave the stored phrase intact.

The start time is independent of the prompt. To write a reply, choose **After source**. This starts on the bar boundary after the piano roll or at the end of the repeated sequence. To place the melody by ear, position the playhead and choose **At cursor**. For a second voice, use the same start as the original. Change the session tempo to adjust the generated note spacing. Starts and recorded MIDI retain their timeline positions in seconds.

The [small local model](../dsp/pattern/README.md) was trained on the CC0 OpenScore Lieder collection. It favors tonal vocal melodies. Audio and MIDI stay on your device.

### Chord generator

Choose a fixed chord shape for parallel movement or **In key** triads or sevenths for scale-aware harmony. Adjust inversion, octave spread and the velocity of the additional voices. The miniature keyboard follows your keys and the most recent chord in playback. Recording with chords on stores the original keys. This lets you change the harmony later. For drum instruments, bypass the chord generator unless you want one hit to trigger several drums.

## Save, print and export

- The piano roll shows the processed notes in purple over the editable input. Printing creates an editable instrument with the current patch, channel settings and routing. The original is muted to avoid doubling. Active mute and solo curves transfer to the printed track. Undo returns both tracks to their previous state.
- Choose **MIDI** in the roll to export the original piano roll or the processed MIDI output. The output includes generated timing, chance decisions and chord voicings. Use [Mixdown](CONSOLE-MIXDOWN.md) for the sound of the synth and effects.
- **Open → Save session** preserves both the input and generated phrases. When the file is reopened, the same MIDI drives playback and mixdown. A mixer template excludes the performance.

## Design notes

The lane keeps the MIDI sources, note transformations, instrument and audio effects in signal order. The [Live MIDI tools](https://www.ableton.com/en/live-manual/12/midi-tools/) and [MIDI effects](https://www.ableton.com/en/live-manual/12/live-midi-effect-reference/) illustrate the distinction between writing notes and processing them in real time. Xpectrum keeps the input available until the user chooses to print a separate track. [Performance compilation](../src/lib/console/midiDevices.ts) runs outside the audio callback. The same compiled notes drive the timeline, MIDI file and audio graph.

Run `npm run bench:console:patterns` to time a 64-step reply, chord expansion, single-note edits and unchanged reads. The default fixture uses 12,000 input notes. The last check keeps 12 undo revisions alive and measures retained heap after explicit garbage collection. This measures control-thread work on the current machine. Use `npm run bench:console:browser` to measure browser playback and export separately.
