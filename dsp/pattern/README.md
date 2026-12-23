# Local models for Sparks

## Melody

The **Melody** mode generates a monophonic MIDI phrase in the browser. [Xpectrum's generator](../../src/lib/console/melody.ts) runs a single 64-unit gated recurrent unit (GRU) and a 23-way projection. The [weights](../../src/lib/console/melodyWeights.ts) use signed 8-bit matrices with per-row scales. The payload occupies 39,672 bytes before base64. It ships with the instrument devices, needs no inference service and runs only when creating or revising a phrase. The audio renderer receives scheduled notes.

## Rebuild

The app builds from the checked-in weights. To retrain, run the following from the repository root. The reference run used Linux x86-64, Python 3.12.14, NumPy 2.3.5 and PyTorch 2.8.0+cpu. Use a recent Python environment with about 200 MB for the score ZIP plus space for dependencies. The ZIP can stay compressed.

```sh
python -m venv /tmp/xpectrum-melody
. /tmp/xpectrum-melody/bin/activate
python -m pip install numpy==2.3.5
python -m pip install torch==2.8.0 --index-url https://download.pytorch.org/whl/cpu
curl -fL 'https://codeload.github.com/OpenScore/Lieder/zip/38c5db510224d9facdc4b08d741fc788cfb58ea8' -o /tmp/lieder.zip
OPENBLAS_NUM_THREADS=1 python dsp/pattern/train.py /tmp/xpectrum-grid.npz --prepare /tmp/lieder.zip --output /tmp/melodyWeights.ts
cmp /tmp/melodyWeights.ts src/lib/console/melodyWeights.ts
npm run test:console
```

The reference corpus ZIP had SHA-256 `51248b7ba04e3ab674532a7f74016e96c1642b4f027622759009a2ff8852b690`. GitHub can regenerate archives, so the pinned commit identifies the score contents.

Omit `--prepare` for later runs with the same prepared data. Use the first logit fixture printed at the end of training to check JS inference in [the tests](../../src/lib/console/midiDevices.test.ts). Keep the CPU implementation, seed and thread count fixed for comparisons. Different math libraries can yield slightly different weights.

## Data and evaluation

The [OpenScore Lieder Corpus](https://musescore.com/openscore-lieder-corpus) is available under [CC0](https://github.com/OpenScore/Lieder/tree/38c5db510224d9facdc4b08d741fc788cfb58ea8). The [training script](train.py) reads the vocal line from MuseScore scores, checks measure lengths, combines ties and estimates major or minor from the signature, pitch durations and cadence. It maps pitches to the nearest of 21 relative scale degrees. A step can also be a rest or a continuation. The same music is sampled on grids of one to four steps per beat. All versions of a score stay in the same partition.

We held out every tenth sorted score file. Of 1,352 candidates, 772 produced usable sequences. Training used 14,175 sequences of 64 steps from 689 scores. Validation used 1,817 sequences from 83 other scores. We selected the best checkpoint on this validation partition over 24 epochs.

| Validation measure | Result |
| --- | ---: |
| Previous symbol, subdivision and density frequency table | 1.4175 nats per step |
| Quantized model | 1.0452 nats per step |
| Correct top symbol including holds and rests | 67.37% |
| Correct pitch when told there is an attack | 34.34% |

These are conditional next-step results. Each example supplies its density category and previous symbols. Validation guided checkpoint selection. These scores do not measure perceived musical quality or predict accuracy on an independent test set. The corpus emphasizes nineteenth-century European art song. Expect tonal, singable lines and less stylistic range than in a model trained on many genres. Generated phrases can resemble existing material.

## Inference

The model sees the previous symbol, last sounded pitch, one- and two-bar lookbacks, position in the bar, density, subdivision and mode. The sampler accepts the top line of a local MIDI prompt. It constrains invalid ties, starts on an attack, favors chord tones on downbeats and uses temperature and a seeded draw. The selected scale maps degree tokens back to pitches. Velocity, chord voicing and timing come from the downstream devices. A session stores the tokens so reopening a song requires no regeneration.

[Magenta Melody RNN](https://github.com/magenta/magenta/tree/main/magenta/models/melody_rnn) informed the use of melodic continuations and bar lookbacks. The implementation and weights here were developed for Xpectrum.

## Percussion

Sparks uses a second network for drums. The [Groove MIDI Dataset](https://magenta.tensorflow.org/datasets/groove) is available from Google LLC under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). See the [credits](../../public/third-party-notices.txt) and Gillick et al., *Learning to Groove with Inverse Sequence Transformations* (ICML 2019).

We map the 4/4 performances into eight kit voices. Each frame represents one sixteenth note plus continuous within-step offsets. Conditioning uses a style family, bar position, hit density, beat or fill, and the last one, two, four, eight and sixteen steps. Two tanh layers of sizes 48 and 32 predict eight independent hit probabilities, velocities and deviations from grid time. Training masks the velocity and offset losses at rests. The network reads the actual chosen hits on the next step. The browser caps simultaneous hits to two hands and a kick, resolves conflicting hat articulations and lets the musician mix the learned timing with the straight grid.

Generation keeps the network on the sixteenth-note grid it learned. The decoder restarts beat accents at each project bar, rescales timing for the output subdivision, and can insert softer hat or ride strokes on a finer grid. In other meters it adapts the bar-length history tap while keeping the shorter taps fixed. This is an adaptation of a 4/4 model. Backbeat strength guides kick and snare, with a rolling limit on extra snare hits outside fills. Ghost note strength and cymbal choice are performance controls.

The training, validation and test splits supplied with GMD stay separate. In the CPU reference run 887 training files supplied 275,472 usable steps. We select the checkpoint by validation loss and quantize weights to signed int8 with per-row scales. For 34,912 held-out test steps the resulting model scored 0.1744 mean hit binary cross-entropy in nats against 0.3392 for constant per-voice probabilities estimated on training data. This measures prediction with the real history available. It cannot assess how much a listener will like a generated beat.

To reproduce the 6,352-byte payload, use the Python packages above with mido 1.3.3. The trainer verifies the downloaded archive against its SHA-256 digest.

```sh
python -m pip install mido==1.3.3
curl -fLO https://storage.googleapis.com/magentadata/datasets/groove/groove-v1.0.0-midionly.zip
python dsp/pattern/train_groove.py groove-v1.0.0-midionly.zip --output src/lib/console/grooveWeights.ts
```

## Bass and chord guidance

Bass uses a seeded rhythmic pass followed by weighted scale-degree selection. The pitch pass knows the next chord on every attack and can approach it by step. Both pitched modes can snapshot the degrees, tonic and rhythm of a progression track. Every part saves its realized phrase so later model changes leave playback intact.
