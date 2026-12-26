# MIDI devices in Console

1. Choose **Console → + → Instrument**. Pick a [synthesizer](CONSOLE-INSTRUMENTS.md) or [sampler](SAMPLER.md) preset and add the track. Leave **Keys** on to play while switching between **Mixer**, **Piano roll** and **Inserts**.
2. Open **Inserts**. On **MIDI input**, add **Step sequencer**, **Sparks** or **Chord generator**. Click a card title to edit it. Press Play to hear the result.
3. Use the device power switches to compare parts. Turn off **Recorded notes** to isolate generated parts. Live keys still sound. A blank track can play a sequence, a Sparks part or a progression by itself.
4. Choose **Print … notes to new track** to edit a performance in the piano roll. Keep the original to try another version.

## Build a backing part

Start with an electric piano and choose **Chord generator → Progression**. Try four chords, four beats per chord, **Pop**, **Sevenths** and **Loop**. Select a chord you like, lock it and use **Generate progression** to try alternatives around it.

On a bass instrument open **Sparks → Bass** and choose the piano track under **Borrow chords**. Try **Foundation** and increase the passing notes. On a drum kit add **Sparks → Percussion** and choose a groove. Match the phrase lengths and repeats across tracks. A 16-step phrase at sixteenth notes lasts one bar of 4/4.

## Chord generator

**Manual** is the original live harmonizer. Play one note to hear a fixed shape, or choose **In key** triads or sevenths. The same harmonization applies to incoming recorded and generated notes. Adjust inversion, spread and the velocity of added voices.

**Progression** generates a separate, clocked part. Live keys, recorded notes and other generators can play over it. Choose a key, scale, style, ending, 2–16 chords and beats per chord. **Tension** changes how the generator weights harmonic choices. Try an open ending to lead into the next phrase, or a resolution for a final section. Locks take priority. Changing a degree by hand locks that slot. Unlock it to let the generator choose again.

Switch between triads, sevenths, add-nine chords and ninths without losing the progression. **Voice leading** favors smaller movements between notes, including the return to the first chord in a loop. **Register** and **Spread** control placement. Choose sustained, pulsed, offbeat, broken, ascending or descending rhythm. Adjust strum, gate, velocity, start and repeats.

The [progression engine](../src/lib/console/progression.ts) weights scale-degree transitions, then works backward from the ending and locked choices to evaluate possible continuations. It samples a path with the seed. A separate search minimizes voice motion across candidate inversions. Style weights are musical heuristics. [Chord transition statistics](https://davidtemperley.com/kp-stats/) and [voice-leading analysis](https://www.music21.org/music21docs/moduleReference/moduleVoiceLeading.html) give useful background.

## Step sequencer

Choose **Pattern** to load a grid. The selected preset stays visible. Hand edits give you a custom pattern. Tap a cell to add a pitch. Select a hit to change velocity, length and chance. Tap a step number to mute the column without losing notes. Page arrows move through time. Octave arrows move the pitch window. A sliced sampler shows the mapped pads.

Enter **Seed** or press **New seed** to rearrange active hits and vary accents and lengths. **Variation** controls the amount. At zero the grid stays unchanged. At the original seed or with **Original**, the starting notes return. Muted columns keep their current notes while you try variations. New seed looks for a visible change. A kit can move a hat independently of the snare, add a softer pickup or leave space in a continuous run. If the active grid is too short or constrained, only accents may change. A blank grid can supply a new idea. If every step is muted, unmute some first.

Choose forward, reverse, alternating or shuffled playback, subdivision and repeats. Gate scales lengths. Swing delays alternate steps on even subdivisions. Chance and shuffle use the saved seed, so playback and mixdown agree.

## Sparks

Choose **Start from** to generate a fresh phrase or draw on the piano roll or step sequence. **After source** positions a reply after the original. **At cursor** starts at the playhead. Density changes how many notes are played. Higher temperature makes less likely choices more common. Keep a seed for a repeatable variation.

| Part | How it works | Controls to try |
| --- | --- | --- |
| Melody | A small recurrent network trained on OpenScore Lieder generates a pitched line. | Range in scale degrees, contour, motif repetition and chord pull |
| Bass | A rhythmic pass places anchors. A pitch pass follows the harmony and chooses approaches to the next root. | Foundation, Walking, Octaves or Syncopated, passing notes, offbeats and octave motion |
| Percussion | A second network trained on the Groove MIDI Dataset predicts eight kit parts with velocity and timing. | Groove, backbeat, offbeats, fills and timing feel |

For melody and bass, **Borrow chords** copies a progression and its timing. Select the source again after changing the progression. Change the clock if the phrase needs more than 64 steps. A single Sparks device plays one role at a time. Use separate tracks for simultaneous parts.

For percussion, choose a kit or a sliced sampler. The order is kick, snare, closed hat, open hat, ride, crash, low tom and high tom. With fewer than eight slices, parts share pads. Simultaneous hits on the same pad keep the stronger hit. The pitched transpose setting stays available when you switch back to melody or bass.

**Timekeeper** chooses hi-hats, ride or neither. **Auto** lets the model decide. **Ghost notes** controls the extra snare strokes between backbeats, leaving fills available. Turn **Backbeat** up to 100% for a firm kick and snare on alternate beats. Percussion supports grids from quarter notes to thirty-seconds, including triplets. The model learned 4/4 grooves and the app adapts its beat accents to the project meter.

Both networks run locally. See the [models, training method and credits](../dsp/pattern/README.md). Existing melody projects open in Sparks.

## Automate a device

Right-click or hold a setting and choose **Automate parameter**. Try a **Swing** ramp on the sequencer, a different **Density** for the second repeat in Sparks or **Strum** changes in a progression. Each track remembers its own lanes. The menu explains when each setting takes effect.

- Recorded MIDI and manual chord controls follow note onsets. Disabling the recorded input keeps the original notes.
- Steps read their controls on the grid. The display waits for a swung hit to sound before it advances. Progression controls can also update at chord boundaries.
- Seeds and controls that generate a phrase take effect at repeat boundaries. Add a second repeat to hear a change during the first pass. A fixed seed gives repeatable playback, seeking, printing and export.
- The lane stores values over time. The device can hold the last value it sampled until the next boundary. The menu shows both values when they differ. Automation also feeds the performed MIDI export.

Preset choice, source, grid, start, length, repeats, drawing notes and device order are arrangement decisions. Edit them directly. **Disable automation** temporarily returns a parameter to its manual setting. **Clear curve…** deletes that lane's points.

## Save, print and export

- The piano roll shows the processed notes in purple over the editable input. Printing creates an editable instrument with the current patch, channel settings and routing. The original is muted to avoid doubling. Active mute and solo curves transfer to the printed track. Undo returns both tracks to their previous state.
- Choose **MIDI** in the roll to export the original piano roll or the processed MIDI output. The output includes generated timing, chance decisions and chord voicings. Use [Mixdown](CONSOLE-MIXDOWN.md) for the sound of the instrument and effects.
- **Open → Save session** preserves both the input and generated phrases. When the file is reopened, the same MIDI drives playback and mixdown. A mixer template excludes the performance.

## Design notes

The lane keeps the MIDI sources, note transformations, instrument and audio effects in signal order. The [Live MIDI tools](https://www.ableton.com/en/live-manual/12/midi-tools/) and [MIDI effects](https://www.ableton.com/en/live-manual/12/live-midi-effect-reference/) illustrate the distinction between writing notes and processing them in real time. Xpectrum keeps the input available until the user chooses to print a separate track. [Performance compilation](../src/lib/console/midiDevices.ts) runs outside the audio callback. The same compiled notes drive the timeline, MIDI file and audio graph.

Run `npm run bench:console:patterns` to time a 64-step reply, chord expansion, single-note edits and unchanged reads. The default fixture uses 12,000 input notes. The last check keeps 12 undo revisions alive and measures retained heap after explicit garbage collection. This measures control-thread work on the current machine. Use `npm run bench:console:browser` to measure browser playback and export separately.
