# The Weather Inside Glass

[Open the 6:36 score in Studio](https://xpectrum.xiaotianfanx.com/studio/#demo) · [Download the editable session](https://xpectrum.xiaotianfanx.com/demo/The-Weather-Inside-Glass.xpectrum)

A glass rim sounds once, becomes a keyboard, breaks into a rainstorm and rings again. The pitch of the first strike anchors a six-note figure. Its intervals move among the instruments, sometimes as a chord, sometimes as the spacing between drops. The final phrase changes one of those intervals.

In an empty Console choose **Open → Open demo**. The download runs alongside audio analysis. The progress window shows the current file, megabytes received and how many sources and sampler sounds are ready. Cancel leaves your session empty. When the score opens, choose **Play**. Open the book in the Console toolbar for the **Demo guide**. The movement titles start playback at each marker. The links on their right open the actual devices, automation and notes. Use **Open another → Save session** to keep edits locally.

To see the drawing inside the sound, switch to **Editor** and select **Image · Meniscus**. Move the display slider all the way to **Spectrogram**. The drop appears around the middle of the fifteen-second clip. Return to **Console** to play the arrangement.

The guide’s [Original mix](https://xpectrum.xiaotianfanx.com/demo/The-Weather-Inside-Glass.mp3) opens the finished Console mixdown in a new tab. Use it to compare your edits or listen on a device that struggles with the live instruments. The MP3 streams only when requested. Studio always plays the editable tracks.

## Listening map

| Start | Passage | Try this in Console |
| --- | --- | --- |
| 0:00 | I · Meniscus | Solo **Image · Meniscus**. Follow the sweep of the falling drop, then add **Glass keys**. One sampled rim strike is mapped across the keyboard. |
| 0:45 | II · Capillary | At 0:52.5 a 13-step sequence enters against the four-beat grid. Change its direction, then listen to how the accents move against the bass. |
| 1:45 | III · Hairline | Open the **Rain kit** sampler. Two of the twelve slices play backwards. Compare their attacks with the short cuts of text and water in the timeline. |
| 2:37.5 | IV · Under glass | **Stretch pins** opens the film phrase at 3:05. Move one pin to change the timing between the rising and falling voices. |
| 3:30 | V · Cloud chamber | The generated answer enters at 3:40. Open **Wire pairs** in Inserts. Bypass the chord device to hear the Sparks line without its shadow. |
| 4:25 | VI · Downpour | Open **Automation** on **Felt & brass**. Follow the changing timbre through the swell. Mute **Ricochet**, then **Cistern**, to separate the struck sounds from their echoes. |
| 5:32.5 | VII · The lip | The rim returns in a quieter register. **Piano roll** takes you to the last pair of glass notes at 6:25. Move the second one or play your own answer. |

## Three scores for the same water

![Meniscus, a droplet and its ripples drawn in frequency coordinates](https://xpectrum.xiaotianfanx.com/demo/Meniscus.png)

Choose **Image**, **Film** or **Poem** at the foot of the guide. Each opens **Media to sound** with the original input and starting settings. Audition the result, try another mapping and choose **Create track**. The original mix stays editable. Solo your new track to hear it alone.

- [Meniscus.png](https://xpectrum.xiaotianfanx.com/demo/Meniscus.png) uses a logarithmic pitch axis. A 15-second scan over 110–3,520 Hz gives the drop its contour. On **Image · Reeds**, the same drawing supplies a 110 Hz wavetable, followed by a 64-pixel spatial FFT tracing four bands of vertical detail.
- [Crossings.mp4](https://xpectrum.xiaotianfanx.com/demo/Crossings.mp4) is a silent twelve-second animation. The motion mapping follows three bands from 105 to 936 Hz. Horizontal motion sends sound across the stereo field.
- [Weather.txt](https://xpectrum.xiaotianfanx.com/demo/Weather.txt) sets repeated words to repeated pitches. The second half of **Text · Weather** uses the binary pattern of “rain in, rain out” as a 25 dB attenuation mask on water, so the rhythm comes from what the text takes away.

> Glass keeps a little weather. Drop by drop, the sky returns to the lip.

## Inside the session

The 11.7 MB file contains seven audio tracks and eight instrument tracks, including six synthesizers and two samplers. The score has 259 audio clips, 19 editable time stretches, 1,497 written MIDI notes, a sequencer, Sparks and a chord device. The default performance plays 1,730 notes. Sixty automation lanes move across the mix. The Wet objects bus and two effects returns feed the master.

The Sound plugin supplied three raw textures of struck glass, paper and underwater movement. Xpectrum's processing, instruments and Console mixer turn them into the score alongside the image, film and text. A reversed fragment of the rim, stretched to five times its length and bent in pitch, supplies the bowed sound on **Glass · Reverse bow**.

The project includes the processed audio and sampler data. No model, microphone or source download is required to play a saved copy. The guide fetches the small original media files only when you choose to remix them. To inspect the complete mix in Editor, open the master channel's output there. During playback, switch to **Meters** to follow the master signal.

## An optional experiment with the agent helper

What can you hear after a note stops? [Reflections.json](./Reflections.json) isolates the opening image track for a spectrogram, then renders 0:22–0:30 twice. Listen to the space around the glass in `Reflections.wav` and `Reflections-no-returns.wav`. The second pass mutes Cistern and Ricochet in a temporary preview. The project stays unchanged.

Put the JSON, the original session and the [Xpectrum helper](https://xpectrum.xiaotianfanx.com/agent/xpectrum.mjs) in a fresh folder. With Node.js 22 or later and Chrome or Chromium installed, run the following command there in a Unix shell.

```sh
node xpectrum.mjs --batch --input The-Weather-Inside-Glass.xpectrum --output-dir . < Reflections.json
```

Compare `Meniscus-score.png` with the original drawing. To try a passage with denser reflections, change both audio ranges to 304–312 seconds and choose a fresh output directory. Rendering a late passage takes longer because the effects process the lead-in.
