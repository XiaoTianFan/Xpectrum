# The Weather Inside Glass

[Open the 7:36 score in Studio](https://xpectrum.xiaotianfanx.com/studio/#demo) · [Download the editable session](https://xpectrum.xiaotianfanx.com/demo/The-Weather-Inside-Glass.xpectrum)

What would it take to turn a single strike on the rim of a glass into a duet, a machine, a storm and finally a different memory of that same strike? Listen for **D, B♭, A, E, F**. The intervals pass from struck glass to a singing line, then come apart as percussion. The last time the figure returns, two pitches have changed.

In an empty Console choose **Open → Open demo**. The download runs alongside audio analysis. The progress window shows the current file, megabytes received and how many sources and sampler sounds are ready. Cancel leaves your session empty. When the score opens, choose **Play**. Open the book in the Console toolbar for the **Demo guide**. The movement titles start playback at each marker. The links on their right open the actual devices, automation and notes. Use **Open another → Save session** to keep edits locally.

To see the drawing inside the sound, switch to **Editor** and select **Image · Meniscus**. Move the display slider all the way to **Spectrogram**. The drop appears around the middle of the fifteen-second clip. Return to **Console** to play the arrangement.

The guide’s [Original mix](https://xpectrum.xiaotianfanx.com/demo/The-Weather-Inside-Glass.mp3?v=2) opens the finished Console mixdown in a new tab. Use it to compare your edits or listen on a device that struggles with the live instruments. The MP3 streams only when requested. Studio always plays the editable tracks.

## Listening map

Choose the title in **Demo guide** to hear a movement. The action beside it takes you inside the performance.

| Start | Passage | Listen for | Try this in Console |
| --- | --- | --- | --- |
| 0:00 | I · Mouth of glass | A sharp attack, an exhalation and the sound of water. The five notes take shape between these objects. | Open **Glass sampler**. Play a low key, then a high one. Listen for the changes in the attack and decay of the same strike. |
| 0:40 | II · A room for two | A four-note bass returns under three increasingly close exchanges between piano and cello. The pace ebbs after the high point. | Solo the **Chamber** bus. Open **Cello sampler** and listen to the bow moving across a single open D, the source of the entire cello part. |
| 1:52 | III · Paper engine | A tear replaces the bow. Thirteen steps cycle against four beats while the paper accelerates from 120 to 160 BPM. | Open **Sequencer**, change its direction, then mute **Torn paper · Follows BPM** to hear the difference between a programmed pattern and a stretched recording. |
| 2:48 | IV · Afterimage | The motor stops. A drop becomes a pitch contour, then a wavetable. Three lights cross and slow. A line of text cuts holes in the water. | Open **Stretch pins** on **Film · Crossing lights**. Move a pin, then undo. Use **Image**, **Film** or **Poem** to try the original media. |
| 3:44 | V · One lung | A breath across a bottle splits into close pitches. The beats between them become audible as the pipes swell. | Open **Automation**. Follow the filter on **Air · Detuned pipes**, then listen to the same moment with the cello muted. |
| 4:48 | VI · Relay | The players pass the glass tune back and forth, turning it upside down and grouping it in threes over a pulse of four. | **Sparks** takes you to the answer on **Prepared wire**. Bypass **Chords** to take away its shadow. |
| 5:36 | VII · Cloudburst | The bass and the overlapping entries gather speed. A break in the pressure lets the droplets through. The whole ensemble surges to 184 BPM and brakes. | Open **Tempo track**. Drag the crest at 6:16 down. Listen to the change in the entries and the paper against the fixed sounds, then undo. |
| 6:32 | VIII · Open window | The duet comes back with B natural and F♯ in place of B♭ and F. The room empties until the rim rings on its own. | **Piano roll** takes you to the last pair of played glass notes at 7:22. Move the second note or play your own answer. |

The folders **Mouths & vessels** and **Projector** organize the sound sources. Collapsing either leaves the sound alone. **Chamber** and **Pressure** are summing folders. Their mixer faders control the musicians and the rhythm section respectively. Try listening to one group at a time, then bring the others in during the storm.

## Three scores for the same water

![Meniscus, a droplet and its ripples drawn in frequency coordinates](https://xpectrum.xiaotianfanx.com/demo/Meniscus.png)

Choose **Image**, **Film** or **Poem** at the foot of the guide. Each opens **Media to sound** with the original input and starting settings. Audition the result, try another mapping and choose **Create track**. The original mix stays editable. Solo your new track to hear it alone.

- [Meniscus.png](https://xpectrum.xiaotianfanx.com/demo/Meniscus.png) uses a logarithmic pitch axis. A 15-second scan over 110–3,520 Hz gives the drop its contour. On **Image · Frozen reeds**, the same drawing supplies a 110 Hz wavetable, followed by a 64-pixel spatial FFT tracing four bands of vertical detail.
- [Crossings.mp4](https://xpectrum.xiaotianfanx.com/demo/Crossings.mp4) is a silent twelve-second animation. The motion mapping follows three bands from 105 to 936 Hz. Horizontal motion sends sound across the stereo field.
- [Weather.txt](https://xpectrum.xiaotianfanx.com/demo/Weather.txt) sets repeated words to repeated pitches. The second half of **Text · Weather** uses the binary pattern of “rain in, rain out” as a 25 dB attenuation mask on water, so the rhythm comes from what the text takes away.

> Glass keeps a little weather. Drop by drop, the sky returns to the lip.

## Inside the session

The 14.5 MB session holds eight audio tracks and ten instruments, including six synthesizers and four samplers. There are 247 audio clips, 38 editable time stretches, 1,600 written notes and 68 automation lanes. The sequencer, Sparks and the chord device bring the default performance to 1,948 notes. Two summing buses and two effects returns feed the master.

The Sound plugin supplied the source recordings of struck glass, paper, water, bottle breath, bowed cello and felt piano. The samples were cut, filtered and levelled for the score. Xpectrum instruments, time stretching, Media to sound, automation and the Console mix turn these short sounds into the performance. Listen for the backwards, bent and lengthened rim on **Glass · Backwards**.

The project includes the processed audio and sampler data. No model, microphone or source download is required to play a saved copy. The guide fetches the small original media files only when you choose to remix them. To inspect the complete mix in Editor, open the master channel's output there. During playback, switch to **Meters** to follow the master signal.

## An optional experiment with the agent helper

What can you hear after a note stops? [Reflections.json](./Reflections.json) isolates the image track at 2:48.51 for a spectrogram, then renders 0:22–0:30 twice. Listen to the space around the glass in `Reflections.wav` and `Reflections-no-returns.wav`. The second pass mutes Cistern and Reflected light in a temporary preview. The project stays unchanged.

Put the JSON, the original session and the [Xpectrum helper](https://xpectrum.xiaotianfanx.com/agent/xpectrum.mjs) in a fresh folder. With Node.js 22 or later and Chrome or Chromium installed, run the following command there in a Unix shell.

```sh
node xpectrum.mjs --batch --input The-Weather-Inside-Glass.xpectrum --output-dir . < Reflections.json
```

Compare `Meniscus-score.png` with the original drawing. To try a passage with denser reflections, change both audio ranges to 304–312 seconds and choose a fresh output directory. Rendering a late passage takes longer because the effects process the lead-in.

## Building the score

The [movement files](../scripts/glass/movements.ts) are the editable score in code. [The tempo map](../scripts/glass/score.ts) uses seconds for picture cues and beats for the players. Every movement ends on a bar line. [The ensemble](../scripts/glass/ensemble.ts) routes the instruments and conforms the paper with the same folder and stretch functions as the Console.

With dependencies installed and FFmpeg on the path, rebuild into a fresh directory at the repository root. The original session is used only as a library of recordings. The script saves a new session, reopens it, then passes the tracks through the Studio mixer at 48 kHz. The WAV is stereo floating point. Set `CHECK=1` to validate and write the session without rendering the full mix.

```sh
OUT=./glass-print node --import tsx scripts/glass/print.ts
```

### Listening and design references

The score uses original notes and recordings. The following readings informed how it moves between acoustic playing and experiments.

- The [LA Phil’s account of the chaconne](https://www.laphil.com/works/chaconne-for-violin-and-piano-in-g-minor) suggests a way to hear change against a returning ground. In the duet, the bass comes back while the players exchange roles.
- [Jlin’s *Akoma* at EMPAC](https://empac.rpi.edu/events/2024/akoma) connects rhythm, movement and light. In the middle of this score, the paper rhythm cuts out so you can hear motion in an image take over.
- [Kali Malone on organ recording](https://www.coeval-magazine.com/coeval/kali-malone) prompted a close listen to breath, space and beating between sustained tones.
- [Nala Sinephro’s *Endlessness* liner notes](https://shorefire.com/album/liner-notes/endlessness) describe a musical thread across changing ensembles. Here the thread is the changing meaning of the first five notes.
- [Matteo Pagamici and Michael Künstle on treating an orchestra as a synthesizer](https://musictech.com/features/interviews/matteo-pagamici-michael-kunstle-dimensions/) informed the handoffs between pitched air, sampled players and synthesis.
