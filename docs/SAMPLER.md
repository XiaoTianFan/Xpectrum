# Sampler

Choose **Console → + → Instrument → Sampler**. Pick a preset and add the track. Open Sampler from the strip in **Mixer**, the instrument in **Inserts** or the preset button in **Piano roll**. Keep **Keys** on to play while adjusting effects or changing the pattern.

## Try a sound

- **For a keyboard instrument**, choose **Chromatic** and set the root key. The root plays at the recorded pitch when pitch controls are neutral. On a pitched sample, **Tune to …** assigns the detected key and adjusts the cents. Try **Gate** with a forward loop. Move the loop inside the sustained part and adjust the loop fade to soften the join.
- **For drums or phrases**, choose **Slices**. Open **Slice**, use **Transients** and adjust sensitivity and minimum gap until the proposed cuts line up with attacks. Press **Create … slices**. Play them from the pads or MIDI. Try **Make pattern → Shuffle → Send to step sequencer**.
- **For multiple recordings of an instrument**, choose **Layered tines** from the sample source menu. Open **Key map**. Each pair of cuts shares one root. A soft touch plays the first recording and a harder touch plays the second. Change **Same key** to **Round robin** to cycle through takes.

## Bring in material

| Source | What goes into the instrument |
| --- | --- |
| Timeline clip | A copy of the audible clip window before channel inserts, with the source offset, stretch, gain and fades. Muted clips are still available. |
| Open recording | The current audio document. |
| Open file | A local file decoded by the browser. For long material select a window of up to 120 seconds. Selecting several files opens **Combine sounds**. |
| Factory sample | A locally generated sound and its playback settings. |

**Combine sounds** accepts files, clips, open recordings and the current trim or cuts. Name the bank, use the arrows to order the rows, then select **Slice pads** or **Key zones**. For a kit, arrange kick, snare, closed hat, open hat, ride, crash, low tom and high tom to match Sparks percussion. For zones, choose pitch detection, note names in filenames such as `C#4_soft.wav` or adjacent keys. Put the quieter takes first for velocity layers. Click **Build instrument**. You can undo the build.

An instrument holds up to 64 cuts and 120 seconds of mono or stereo audio at 8–96 kHz after decoding. A bank uses the highest source rate. Each piece is converted separately. A mono source plays equally on both sides of a stereo bank. For longer material trim a timeline clip first. Loading a source copies its audio, so later edits to the original clip stay separate.

## Edit the map

Drag the in and out handles, or enter times. Zoom with the wheel or pinch. **Pan sample** moves the view. **Fit waveform** shows the entire source. Toggle **Zero crossings** for precise cuts. Drag numbered boundaries to refine timing. Use **Split** to add a marker and the trash icon to remove one. Tap a region to hear it. The moving lines follow sounding voices. **Silence keys** stops live auditions while the arrangement keeps playing.

The **Slice** tab previews proposed boundaries with dashed lines. **Transients** looks for changes in spectral energy and attacks. **Silence** separates sounds by level and minimum quiet time. **Beats** uses the project tempo. **Equal parts** divides the window evenly. Creating new cuts replaces the old map. Undo brings it back.

In **Pad settings** under Slices or **Sound** under Zones, set an individual cut’s tune, pan, gain, playback length, direction and choke group. A new hit cuts off older sounds in the same nonzero group. Put open and closed hats in one group. **Gate** follows note length, **One-shot** plays the cut out, and **Play through** continues into later material. A gated loop can run forward or bounce. In slices and zones each key loops within its own cut.

In **Zones**, **Learn roots** estimates pitch and cent correction for each cut. Check the results on noisy attacks, chords and unpitched sounds. Set the root and correction by hand for any exception. Notes between roots use the nearer recording. Equal roots share velocity ranges or rotate with each strike. Playback and live keys have independent rotation counters. A tapped layer auditions that take directly.

## Perform and save

**Make pattern** can traverse, reverse, bounce, shuffle or scatter the cuts. Euclidean spacing distributes the chosen number of attacks over a repeating cycle. Use the seed and swing for variations. **Send to step sequencer** writes a grid for the [MIDI devices](CONSOLE-MIDI.md). **Place original timing in piano roll** adds one pass of MIDI notes at the source offsets. The instrument settings still shape their sound.

Right-click a parameter or hold it still on a touchscreen and choose **Automate parameter**. For example, select a pad and automate only its gain, pan, tuning, correction, group, length or direction. Pad numbers are one-based and refer to positions on the map. Changing the pad layout can change the sound a lane addresses.

In Keys mode, hold a sample start, end or loop marker, or its numerical field, to automate it in seconds of source audio. Moving boundaries stay inside the source and the loop stays inside the playable range. Start, end, loop, direction and other note-specific settings are captured when each note starts. A held note keeps its window. The display shows the setting for the next note. The underlying sample and slice boundaries remain intact. See [automation controls](CONSOLE-MIXER.md#automate-a-mix) to disable or resume a lane.

The four sound sections control pitch and level, amplitude envelope, resonant filter, and motion. Start offset and scatter change where each note begins. Try a small envelope sweep on a low-pass filter. Choose one voice to use glide. Use the automation controls beside the dials to draw changes on the timeline. The sampler changes pitch by varying playback speed, so higher notes consume the same material faster. Use a loop for a sustained tone, or stretch the source clip first for a specific duration.

**Save session** embeds the original sample once per shared source and keeps the cut map and edits. A mixer template carries settings without the media or map. MIDI export holds notes and controllers. Choose [Mixdown](CONSOLE-MIXDOWN.md) to render the instrument and effects into audio.

## Implementation and references

[Root detection](../src/lib/console/samplePitch.ts) uses a normalized period estimate and checks whether the frequency peaks support the same harmonic series. It can recover high notes and a weak fundamental. A second window and a periodicity check guard against assigning noise to a key. Use one note per zone for best results. Chords, heavy vibrato and instruments with strong octave stops can still give ambiguous roots. Check the assignments by ear or load note names from filenames.

The [audio reader](../src/lib/console/sampleReader.ts) uses shared windowed-sinc tables and prefiltered source levels. It switches to full-rate filtering near a trim boundary to avoid leaking the next slice into a hit. [Sample analysis](../src/lib/console/sampleAnalysis.ts) and bank preparation run outside the audio callback. The same voices handle stopped keyboard monitoring, playback and mixdown.

Design references include [Ableton Live’s instrument reference](https://www.ableton.com/en/live-manual/12/live-instrument-reference/), [Serato Sample](https://serato.com/sample), [Renoise waveform editing](https://tutorials.renoise.com/wiki/Sampler_Waveform), [SFZ mapping and performance controls](https://sfzformat.com/opcodes/) and [Essentia onset measures](https://essentia.upf.edu/reference/std_OnsetDetection.html).
