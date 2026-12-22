"""Reproduce Xpectrum's local melody GRU. Only run when rebuilding the model.

See README.md for the pinned CC0 corpus, requirements and command line.
Names, lyrics, and audio never enter the model. The music is represented
as attacks, continuations and rests on a beat grid, relative to the key.
"""
import argparse
import base64
from collections import Counter
from fractions import Fraction
import json
from pathlib import Path
import statistics
import xml.etree.ElementTree as ET
from zipfile import ZipFile

import numpy as np


REVISION = "38c5db510224d9facdc4b08d741fc788cfb58ea8"
DURATIONS = {"breve": 8, "whole": 4, "half": 2, "quarter": 1,
             "eighth": 0.5, "16th": 0.25, "32nd": 0.125, "64th": 0.0625}
MAJOR = [0, 2, 4, 5, 7, 9, 11]
MINOR = [0, 2, 3, 5, 7, 8, 10]
# previous step, previous attack, 1 and 2 bars back, relative bar position,
# phrase density, rhythmic subdivision, major or minor.
FIELDS = [23, 22, 23, 23, 16, 5, 4, 2]
HIDDEN = 64
CONTEXT = 64


def read_score(data):
    score = ET.fromstring(data).find("Score")
    if score is None:
        return
    staff = score.find("Staff")
    if staff is None or not staff.findall(".//Lyrics"):
        return
    meter = None
    signature = None
    notes = []
    bar = 0
    for measure in staff.findall("Measure"):
        voice = measure.find("voice")
        if voice is None:
            return
        time = voice.find("TimeSig")
        if time is not None:
            beats = 4 * int(time.findtext("sigN")) / int(time.findtext("sigD"))
            if (meter and beats != meter) or beats not in (2, 3, 4, 6):
                return
            meter = beats
        if meter is None:
            return
        key = voice.findtext("KeySig/accidental")
        if key is not None:
            if signature is not None and signature != int(key):
                return
            signature = int(key)
        length = 4 * float(Fraction(measure.get("len"))) if measure.get("len") else meter
        start = bar + meter - length if bar == 0 and length < meter else bar
        cursor = start
        stretch = 1
        for item in voice:
            if item.tag == "Tuplet":
                stretch *= int(item.findtext("normalNotes", "1")) / int(item.findtext("actualNotes", "1"))
                continue
            if item.tag == "endTuplet":
                stretch = 1
                continue
            if item.tag not in ("Rest", "Chord"):
                continue
            if any(child.tag.startswith(("grace", "acciaccatura", "appoggiatura")) for child in item):
                continue
            kind = item.findtext("durationType")
            if kind == "measure":
                elapsed = length
            elif kind in DURATIONS:
                elapsed = DURATIONS[kind] * stretch * (2 - 2 ** (-int(item.findtext("dots", "0"))))
            else:
                return
            if item.tag == "Chord":
                pitches = item.findall("Note")
                if not pitches:
                    return
                head = max(pitches, key=lambda x: int(x.findtext("pitch")))
                pitch = int(head.findtext("pitch"))
                tie = head.find("Spanner[@type='Tie']/prev") is not None or head.find("endSpanner") is not None
                if tie and notes and notes[-1][2] == pitch and abs(notes[-1][1] - cursor) < 0.0001:
                    notes[-1][1] = cursor + elapsed
                else:
                    notes.append([cursor, cursor + elapsed, pitch])
            cursor += elapsed
        bar = start + length
        if abs(cursor - bar) > 0.001:
            return
    if len(notes) < 32:
        return
    # Cadence, tonic-triad weight and leading tones estimate the mode
    # of a notated key signature. The key isn't used as a literal pitch.
    tonic = (7 * (signature or 0)) % 12
    weights = Counter()
    for a, b, p in notes:
        weights[(p - tonic) % 12] += b - a
    last = (notes[-1][2] - tonic) % 12
    minor = int(last == 9 or (last not in (0, 7) and
                             weights[9] + weights[8] * 2 > weights[0] + weights[7] / 3))
    tonic = (tonic - minor * 3) % 12
    center = statistics.median(n[2] for n in notes) - 4
    root = tonic + 12 * round((center - tonic) / 12)
    intervals = MINOR if minor else MAJOR
    degrees = [root + 12 * (i // 7) + intervals[i % 7] for i in range(-7, 14)]
    mapped = {p: min(range(21), key=lambda i: abs(degrees[i] - p)) + 2 for _, _, p in notes}
    for div in (1, 2, 3, 4):
        width = int(meter * div)
        data = np.zeros(round(bar * div), dtype=np.uint8)
        for a, b, p in notes:
            first, stop = round(a * div), round(b * div)
            if first < len(data):
                data[first] = mapped[p]
                data[first + 1:stop] = 1
        sounding = np.flatnonzero(data)
        if not len(sounding):
            continue
        lo = sounding[0] // width * width
        hi = (sounding[-1] // width + 1) * width
        yield data[lo:hi], width, div, minor


def examples(tokens, width, div, minor):
    x = np.arange(len(tokens))
    last = np.maximum.accumulate(np.where(tokens > 1, x, -1))
    phrase = max(1, round(24 / width)) * width
    groups = x // phrase
    density = np.bincount(groups, weights=tokens >= 2) / np.bincount(groups)
    level = np.digitize(density, [0.14, 0.28, 0.43, 0.64])
    prev = lambda n: np.where(x >= n, tokens[np.maximum(0, x - n)], 0)
    previous = np.where(last >= 0, tokens[last].astype(int) - 1, 0)
    vectors = np.stack([prev(1), np.r_[0, previous[:-1]], prev(width), prev(width * 2),
                        (x % width) * 16 // width, level[groups], x * 0 + div - 1,
                        x * 0 + minor, tokens], axis=1).astype(np.uint8)
    for start in range(0, len(tokens) - CONTEXT + 1, CONTEXT):
        part = vectors[start:start + CONTEXT]
        if np.count_nonzero(part[:, -1] > 1) >= 4:
            yield part


def prepare(source, cache):
    train, test = [], []
    scores = total = 0
    with ZipFile(source) as z:
        files = sorted(f for f in z.namelist() if f.endswith(".mscx") and "/scores/" in f)
        if not files or not files[0].startswith("Lieder-" + REVISION + "/"):
            raise ValueError("Use the pinned OpenScore Lieder ZIP described in README.md")
        for i, f in enumerate(files):
            if i % 200 == 0:
                print("Read", i, "scores", flush=True)
            target = test if i % 10 == 0 else train
            before = len(target)
            for args in read_score(z.read(f)):
                target.extend(examples(*args))
            if before != len(target):
                scores += 1
                total += i % 10 == 0
    print(f"Used {scores} of {len(files)} scores, including {total} held out.")
    np.savez_compressed(cache, train=np.array(train), test=np.array(test))


def baseline(data, held):
    def context(a):
        return ((a[..., 6].astype(int) * 5 + a[..., 5]) * 23 + a[..., 0])

    counts = np.full((20 * 23, 23), 0.5)
    np.add.at(counts, (context(data), data[..., -1]), 1)
    p = counts / counts.sum(axis=1, keepdims=True)
    return -np.log(p[context(held), held[..., -1]]).mean()


def fit(cache, output, epochs, threads):
    import torch
    from torch import nn
    torch.manual_seed(17381)
    torch.set_num_threads(threads)
    torch.use_deterministic_algorithms(True)

    data = np.load(cache)
    print("Examples", data["train"].shape, data["test"].shape)
    print("Density + subdivision + previous-token baseline NLL (nats)",
          baseline(data["train"], data["test"]))
    training = torch.from_numpy(data["train"]).long()
    held = torch.from_numpy(data["test"]).long()
    offsets = torch.tensor(np.cumsum([0] + FIELDS[:-1]))

    class Melody(nn.Module):
        def __init__(self):
            super().__init__()
            self.cell = nn.GRU(sum(FIELDS), HIDDEN, batch_first=True)
            self.dropout = nn.Dropout(0.1)
            self.head = nn.Linear(HIDDEN, 23)

        def forward(self, rows):
            indices = rows[:, :, :-1] + offsets
            x = torch.zeros(*indices.shape[:2], sum(FIELDS))
            x.scatter_(2, indices, 1)
            state, _ = self.cell(x)
            return self.head(self.dropout(state)).reshape(-1, 23)

    loss = nn.CrossEntropyLoss()

    @torch.no_grad()
    def evaluate(model):
        model.eval()
        logits = torch.cat([model(chunk) for chunk in held.split(256)])
        y = held[..., -1].reshape(-1)
        attacks = y >= 2
        pitch = logits[attacks, 2:]
        acc = (logits.argmax(-1) == y).float().mean().item()
        pitch_acc = (pitch.argmax(-1) + 2 == y[attacks]).float().mean().item()
        return loss(logits, y).item(), acc, pitch_acc

    model = Melody()
    optimizer = torch.optim.AdamW(model.parameters(), lr=0.005, weight_decay=0.005)
    schedule = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, epochs, 0.0008)
    best = float("inf")
    for e in range(epochs):
        model.train()
        for batch in training[torch.randperm(len(training))].split(128):
            logits = model(batch)
            objective = loss(logits, batch[..., -1].reshape(-1))
            optimizer.zero_grad(set_to_none=True)
            objective.backward()
            nn.utils.clip_grad_norm_(model.parameters(), 1.0)
            optimizer.step()
        schedule.step()
        score, accuracy, notes = evaluate(model)
        print(f"Epoch {e+1}: NLL {score:.5f} accuracy {accuracy:.5f} pitch {notes:.5f}", flush=True)
        if score < best:
            best = score
            checkpoint = {k: v.clone() for k, v in model.state_dict().items()}

    # Per-output-channel int8, including a Float32 scale per row. Preserve
    # both GRU biases (the candidate's recurrent bias is reset-gated).
    blob = bytearray()
    for key, x in checkpoint.items():
        if x.dim() == 2:
            scale = x.abs().amax(dim=1, keepdims=True).clamp(min=1e-8) / 127
            q = (x / scale).round().clamp(-127, 127).to(torch.int8)
            blob += scale.numpy().astype("<f4").tobytes()
            blob += q.numpy().tobytes()
            x.copy_(q * scale)
        else:
            blob += x.numpy().astype("<f4").tobytes()
    model.load_state_dict(checkpoint)
    print("Quantized model", len(blob), "bytes, validation NLL, accuracy, pitch", evaluate(model))
    # Emit a small numeric parity fixture in the log for JS inference tests.
    fixture = held[0, :4]
    with torch.no_grad():
        print("Features", json.dumps(fixture[:, :-1].tolist()))
        print("Logits", json.dumps([round(x, 6) for x in model(fixture.unsqueeze(0))[-1].tolist()]))
    content = "// Generated by dsp/pattern/train.py using OpenScore Lieder (CC0).\n"
    content += "// Packed GRU + linear layer. See dsp/pattern/README.md.\n"
    content += "export const MELODY_WEIGHTS =\n  '" + base64.b64encode(blob).decode() + "'\n"
    output.write_text(content, encoding="utf-8")


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("cache", type=Path)
    p.add_argument("--prepare", type=Path, metavar="ZIP")
    p.add_argument("--output", type=Path)
    p.add_argument("--epochs", type=int, default=24)
    p.add_argument("--threads", type=int, default=2)
    args = p.parse_args()
    if args.prepare:
        prepare(args.prepare, args.cache)
    if args.output:
        fit(args.cache, args.output, args.epochs, args.threads)
