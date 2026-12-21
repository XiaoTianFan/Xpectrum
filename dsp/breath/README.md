# De-breath

The audio worker computes 16 normalized band energies, two spectral concentration
features and two relative level features every 8 ms. Seven temporal convolution
layers use context on both sides. Their signed 8-bit weights, per-output scales
and biases occupy 9,572 bytes before encoding. Inference is local, using the
existing SIMD kernel or a TypeScript fallback. Nothing is downloaded on opening
the tool. Only the detection copy is resampled. The gain envelope acts on the
original samples, linked across channels.

Sensitivity changes the decision threshold and minimum event duration. The
postprocessor requires a confident core, allows weaker edges, and checks for
digital silence, concentrated high-frequency hiss and sharp attacks followed
by a regular decay. These protections trade some recall for fewer cuts in
wanted sound. The detector was trained primarily for isolated voices. In
particular, unvoiced consonants, quiet singing and noisy instruments can
sound like breaths. Listen to the removed signal, especially before gating.

## Evaluation

Re-run the shipped detector at the recordings' native sample rates with
`node --import tsx dsp/breath/evaluate.mjs /path/to/data`. The test includes
clips with no annotated breath. The speech set contains all 455 Respiro-en
test-clean clips. The singing set contains 75 clips by six held-out singers
(f3, f8, m6, m9, m1, m4). Three files with ambiguous singer identifiers
are excluded from both training and testing. A detection counts at most
once, with at least 25% intersection over union against one unused annotated
breath on the 8 ms grid. An unmatched detection may include an unlabeled
breath. These are event counts, not a listening test.

| Set | Sensitivity | Matches | Extra detections | Misses |
| --- | ---: | ---: | ---: | ---: |
| Speech | 35 | 402 | 4 | 78 |
| Speech | 50 (default) | 425 | 9 | 55 |
| Speech | 65 | 446 | 22 | 34 |
| Singing | 35 | 38 | 7 | 20 |
| Singing | 50 (default) | 49 | 17 | 9 |
| Singing | 65 | 51 | 26 | 7 |

## Rebuilding the weights

The optional training environment used Python 3.12, NumPy 2.3.5, SciPy 1.17.0
and PyTorch 2.8.0 on CPU. There is no Python dependency for the application or
its build. Run `python dsp/breath/train.py /path/to/data /tmp/weights.ts` and
compare with `src/lib/processors/breathWeights.ts`. Different numerical
libraries or CPU instruction sets may produce different weights.

Put the following files in the data directory. Preserve annotation order and
use mono 16-bit PCM WAV at the original rates. No recordings or labels are
bundled in this repository.

- `dev-clean.csv` and `test-clean.csv` from the `datasets` directory of
  [Respiro-en](https://github.com/ydqmkkx/Respiro-en/tree/70e01c60c2f582c41092730680f2894ab24d6467/datasets).
  Use the WAVs with the corresponding IDs in `dev/<id>.wav` and `test/<id>.wav`
  from [LibriTTS-R](https://www.openslr.org/141/)
  ([mirror](https://huggingface.co/datasets/mythicinfinity/libritts_r/tree/0d1718db351207d5a493135a62d5ed8cc4733830)).
- `clips.jsonl` and `breaths.jsonl` from
  [Vocalset-Breath](https://huggingface.co/datasets/Ewakaa/Vocalset-Breath/tree/86be3b2eb6884983ff328c35390e88cc1694db87).
  Use the matching [VocalSet](https://doi.org/10.5281/zenodo.1442513)
  recordings as `vocal/<clip_id>.wav`
  ([mirror](https://huggingface.co/datasets/Bill13579/vocalset-mirror/tree/00fa241c9c941d8f6b1c5e640a1111e0e67a3815)).

Training uses 376 speech clips and 123 singing clips with five input
variants, plus 620 synthesized examples. Validation uses 144 speech clips
(every fifth speaker in sorted dev-clean IDs) and 49 singing clips (f4, f9,
m7, m11). The script selects a checkpoint by validation performance. Test
audio is used only for evaluation. See the [dataset credits and licenses](../../public/third-party-notices.txt)
and the [Respiro-en paper](https://www.isca-archive.org/interspeech_2024/yang24c_interspeech.html).
