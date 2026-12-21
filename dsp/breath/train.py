"""Train the local De-breath classifier. See README.md for the data layout."""

import argparse
import base64
import csv
import json
import math
import struct
import textwrap
import time
import wave
from pathlib import Path

import numpy as np
import torch as pt
from scipy import fft, signal
from torch import nn
from torch.nn import functional as F


def read(path):
    with wave.open(str(path)) as w:
        if w.getnchannels() != 1 or w.getsampwidth() != 2:
            raise ValueError(f"Expected 16-bit mono WAV at {path}")
        sr = w.getframerate()
        x = np.frombuffer(w.readframes(w.getnframes()), "<i2").astype("f") / 32768
    return signal.resample_poly(
        x, 16000 // math.gcd(sr, 16000), sr // math.gcd(sr, 16000)
    )


def catalog(root):
    def annotations(name):
        return map(json.loads, (root / name).read_text(encoding="utf-8").splitlines())

    clips = {a["clip_id"]: a for a in annotations("clips.jsonl")}
    for c in clips.values():
        c["labels"] = []
        c["ignore"] = []
        c["hard"] = []
    for a in annotations("breaths.jsonl"):
        dest = {"breath": "labels", "hard_negative": "hard"}.get(a["kind"], "ignore")
        clips[a["clip_id"]][dest].append(
            [a["start_sec"], a["end_sec"], a["confidence"]]
        )
    for id, clip in clips.items():
        clip["speaker"] = id.split("_")[0]
        clip["path"] = "vocal/" + id + ".wav"
        prefix = clip["speaker"]
        clip["split"] = (
            "vocal-test"
            if prefix
            in ["f3", "f8", "m6", "m9", "m1", "m4", "caro", "dona", "arpeggios"]
            else "vocal-val"
            if prefix in ["f4", "f9", "m7", "m11"]
            else "vocal"
        )
    with (root / "dev-clean.csv").open(encoding="utf-8", newline="") as rows:
        samples = list(csv.reader(rows))[1:]
    val = sorted({t[0].split("_")[0] for t in samples})[::5]
    for id, anno in samples:
        prefix = id.split("_")[0]
        clips[id] = {
            "clip_id": id,
            "speaker": prefix,
            "labels": [z + ["high"] for z in json.loads(anno)],
            "ignore": [],
            "hard": [],
            "path": "dev/" + id + ".wav",
            "split": "val" if prefix in val else "train",
        }
    return {k: c for k, c in clips.items() if c["split"] != "vocal-test"}


D = 20
edges = np.array(
    [2, 5, 9, 14, 20, 27, 36, 47, 60, 74, 90, 108, 128, 151, 177, 207, 240]
)
window = np.hanning(2048)[::4].astype("f")


def features(x):
    z = np.lib.stride_tricks.sliding_window_view(np.pad(x, (256, 255)), 512)[::128]
    power = abs(fft.rfft(z * window)) ** 2
    bands = np.add.reduceat(power, edges, axis=1)[:, :-1]
    total = bands.sum(axis=1) + 1e-17
    floor = np.maximum(total * 1e-6, 1.0e-23)
    shape = np.log10(np.maximum(bands, floor[:, None]) / total[:, None]) * 10

    def concentration(j, k):
        g = power[:, j:k]
        m = g.max(axis=1)
        return (np.log10((m + floor * 0.01) / (g.sum(axis=1) + floor)) * 10 + 10) * 0.2

    crest = concentration(2, 48)
    top = concentration(48, 240)
    db = np.maximum(10 * np.log10(total / 98256), -130.0)
    t = np.arange(len(db), dtype="f")

    def envelope(y, k):
        return np.maximum(
            np.maximum.accumulate(y + k * t) - k * t,
            np.maximum.accumulate((y - k * t)[::-1])[::-1] + k * t,
        )

    delta = db - envelope(db, 0.044)
    rise = db + envelope(-db, 0.19)
    return np.column_stack(
        (
            (shape + 23) * 0.065,
            crest,
            top,
            np.maximum(-2.0, (delta + 21) * 0.053),
            np.minimum(2.0, (rise - 20) * 0.052),
        )
    ).astype("f"), db


def labeled(root, c):
    x = read(root / c["path"])
    times = np.arange((len(x) + 127) // 128) * 0.008
    y = np.zeros(len(times), "f")
    w = np.ones_like(y)
    for a, b, d in c["ignore"]:
        w[(times >= a) & (times <= b)] = 0.12
    for a, b, d in c["hard"]:
        w[(times >= a) & (times <= b)] = 1.4
    for a, b, d in c["labels"]:
        pos = (times >= a) & (times <= b)
        y[pos] = 1.0
        w[pos] = {"high": 1, "medium": 0.8, "low": 0.55}[d]
    return x, y, w


def augment(x, rng, kind):
    # Vary capture colour, stationary noise and short room tails.
    u = rng.random
    if kind == 0:
        return x
    if u() < 0.65:
        bands = np.array([0, 70, 160, 340, 900, 2000, 4000, 6000, 8000])
        gain = rng.normal(0, 2.4, len(bands)) + np.linspace(
            0, rng.uniform(-8, 6), len(bands)
        )
        gain[:3] -= [18, 8, 1]
        if u() < 0.25:
            gain[-2:] -= [8, 45]
        if u() < 0.1:
            gain[-4:] -= [6, 24, 50, 56]
        h = signal.firwin2(257, bands, 10 ** (gain / 20), fs=16000).astype("f")
        x = signal.fftconvolve(x, h, mode="same")
    if u() < 0.34:
        n = int(rng.uniform(0.15, 0.8) * 16000)
        ir = np.exp(-6.91 * np.arange(n) / n) * rng.standard_normal(n)
        ir[: int(rng.uniform(0.01, 0.03) * 16000)] = 0
        ir *= rng.uniform(0.09, 0.55) / np.linalg.norm(ir)
        ir[0] = 1
        x = signal.fftconvolve(x, ir.astype("f"))[: len(x)]
    if u() < 0.88:
        noise = rng.standard_normal(len(x)).astype("f")
        a = rng.uniform(-0.2, 0.999)
        noise = signal.lfilter([1], [1, -a], noise).astype("f")
        if u() < 0.4:
            noise = signal.sosfilt(
                signal.butter(2, rng.uniform(100, 4000), fs=16000, output="sos"), noise
            ).astype("f")
        noise *= np.std(x) * 10 ** (-rng.uniform(22, 55) / 20) / np.std(noise)
        x = x + noise
    return x.astype("f")


def synth(seed):
    rng = np.random.default_rng(seed)
    n = 16000 * 4
    t = np.arange(n) / 16000
    v = rng.uniform

    def noise(a, b, order=3):
        w = rng.standard_normal(n)
        if a or b:
            w = signal.sosfilt(
                signal.butter(order, [a, b], fs=16000, btype="bandpass", output="sos"),
                w,
            )
        return w / w.std()

    def note():
        f = v(75, 380)
        phase = 2 * np.pi * (f * t + v(0, 0.24) * np.sin(2 * np.pi * t * v(1, 6)))
        voice = sum(
            v(0.4, 1) / j * np.sin(phase * j) for j in range(1, rng.integers(2, 16))
        )
        return voice * v(0.035, 0.26) * (0.72 + 0.26 * np.cos(v(5, 19) * t))

    x = np.zeros(n)
    a = np.arange((n + 127) // 128) * 0.008
    y = np.zeros_like(a)
    if v() < 0.65:
        x += noise(v(15, 560), v(600, 7600)) * 10 ** v(-5, -2.3)
    # Harmonic phrases alternating with breath, sibilance, silence or interference.
    if seed % 6:
        env = np.ones(n)
        for center in [1.0, 3.0]:
            dur = v(0.145, 0.825)
            margin = v(-0.05, 0.33)
            pos = (t - center) / dur
            env *= np.clip((abs(pos) - 0.5) * dur * 55 - 55 * margin, 0, 1)
            curve = np.cos(np.minimum(0.5, abs(pos)) * np.pi) ** v(0.26, 2.4)
            level = v(0.0015, 0.035)
            j = rng.integers(0, 9)
            if j < 4:
                part = noise(v(70, 920), v(1650, 5500), rng.integers(1, 5))
                if v() < 0.48:
                    part += v(0.2, 0.8) * noise(v(50, 300), v(4800, 7650), 2)
                y[abs(a - center) < dur * 0.47] = 1
            elif j == 4:
                part = noise(v(3300, 5600), v(6200, 7900), 5) * 2.1
            elif j == 5:
                part = noise(18, v(63, 221), 4)
            elif j == 6:
                part = note() * 4
            elif j == 7:
                part = noise(0, 0) * 2.5
                curve = abs(pos) < 0.26
            else:
                part = 0
            x += curve * level * part
        if seed % 8 != 1:
            x += note() * env
    else:
        # Pitched sounds, decaying percussion and reverb tails do not imply breath.
        if v() < 0.5:
            x += note() * v(0.02, 1)
        impulse = noise(v(35, 3700), v(4100, 7500), 2)
        decay = np.exp(-(t % v(0.1, 1.5)) / v(0.013, 0.14))
        x += impulse * decay * v(0.012, 0.15)
        x += decay * v(0.01, 0.15) * np.sin(2 * np.pi * t * v(55, 205))
    f, db = features(x.astype("f"))
    return np.column_stack((f, y, np.full_like(y, 0.62), db)).astype("f")


def net(width=20, dils=(1, 2, 4, 8, 16, 24, 32)):
    layers = []
    ins = D
    for d in dils:
        layers.extend(
            (
                nn.Conv1d(ins, width, 3, padding=d, dilation=d, bias=False),
                nn.BatchNorm1d(width),
                nn.LeakyReLU(0.1),
                nn.Dropout(0.07),
            )
        )
        ins = width
    layers.append(nn.Conv1d(ins, 1, 1))
    return nn.Sequential(*layers)


def array(rows):
    padded = [np.pad(x, ((0, 160), (0, 0))) for x in rows]
    sizes = np.array([len(x) for x in padded])
    ends = sizes.cumsum()
    i = np.arange(ends[-1])
    i = i[i < ends[np.searchsorted(ends, i, side="right")] - 160]
    return pt.from_numpy(np.vstack(padded)), pt.LongTensor(i)


def score(out, t, w):
    p = out > 0
    yes = t > 0.5
    tp = float((p * yes * w).sum())
    pos = float((yes * w).sum())
    detected = float((p * w).sum())
    return " ".join(
        "%4.1f" % (f * 100)
        for f in [tp / max(1, detected), tp / pos, 2 * tp / (pos + detected)]
    )


@pt.no_grad()
def valid(model, data):
    scores = []
    metric = 0
    model.eval()
    for x, i in data:
        pred = pt.cat([model(a[:, :D].T[None]).flatten() for a in x.split(48000)])[i]
        t = x[i, D]
        w = x[i, D + 1]
        scores.append(score(pred, t, w))
        metric += float(
            (
                F.binary_cross_entropy_with_logits(pred - 1.2, t, reduction="none") * w
            ).mean()
        )
    return metric, " | ".join(scores)


def export(m, path):
    buf = bytearray()
    for j in range(0, len(m), 4):
        l = m[j]
        w = l.weight.detach().numpy()
        if j < len(m) - 1:
            bn = m[j + 1]
            s = (bn.weight / pt.sqrt(bn.running_var + bn.eps)).detach().numpy()
            bias = bn.bias.detach().numpy() - bn.running_mean.detach().numpy() * s
            w = w * s[:, None, None]
        else:
            bias = l.bias.detach().numpy()
        rows = w.reshape((len(w), -1))
        scale = np.maximum(abs(rows).max(axis=1), 1e-8) / 127
        q = np.round(rows / scale[:, None]).astype("i1")
        buf.extend(
            struct.pack(
                "<BBB", w.shape[1], len(w), l.dilation[0] if w.shape[-1] == 3 else 0
            )
        )
        buf.extend(bias.astype("<f4").tobytes())
        buf.extend(scale.astype("<f4").tobytes())
        buf.extend(q.tobytes())
    enc = base64.b64encode(buf).decode()
    Path(path).write_text(
        "// Generated by dsp/breath/train.py. Training sources and credits are in dsp/breath/README.md.\nexport const packed =\n  "
        + " +\n  ".join("'" + z + "'" for z in textwrap.wrap(enc, 116))
        + ";\n"
    )
    print("packed bytes", len(buf))


def train(root, output):
    pt.set_num_threads(2)
    pt.set_num_interop_threads(1)
    pt.manual_seed(347)
    t0 = time.time()
    weight = 2.8
    batch = 32
    epochs = 38
    clips = catalog(root)
    data = []
    val = []
    for kind in range(5):
        rng = np.random.default_rng(9486 + kind)
        train_rows = []
        held = {"val": [], "vocal-val": []}
        for clip in clips.values():
            x, y, w = labeled(root, clip)
            f, db = features(augment(x, rng, kind))
            row = np.column_stack((f, y, w, db))
            if clip["split"] in held:
                held[clip["split"]].append(row)
            else:
                train_rows.append(row)
        if kind < 2:
            val.extend(array(rows) for rows in held.values())
        # Use a new set of generated breath and percussion examples for each pass.
        train_rows.extend(synth(459 + kind * 124 + i) for i in range(124))
        data.append(array(train_rows))
    length = data[0][1].size(0)
    model = net()
    opt = pt.optim.AdamW(model.parameters(), lr=0.004, weight_decay=0.013)
    crop = 320
    steps = round(length / (crop * batch)) * 2
    lr = pt.optim.lr_scheduler.OneCycleLR(
        opt, max_lr=0.004, steps_per_epoch=steps, epochs=epochs, pct_start=0.16
    )
    best = 100
    for ep in range(epochs):
        model.train()
        lossval = []
        for j in range(steps):
            a = 0 if j % 3 == 0 else int(pt.randint(len(data), ()))
            x, i = data[a]
            idx = i[pt.randint(length, (batch, 1))] + pt.arange(crop) - crop // 2
            b = x[idx % len(x)]
            feats = b[:, :, :D].transpose(1, 2)
            y = model(feats).squeeze(1)
            loss = F.binary_cross_entropy_with_logits(
                y, b[:, :, D], weight=b[:, :, D + 1], pos_weight=pt.tensor(weight)
            )
            opt.zero_grad(set_to_none=True)
            loss.backward()
            opt.step()
            lr.step()
            lossval.append(loss.item())
        if ep <= 6 or ep % 2 == 0 or ep + 2 >= epochs:
            metric, text = valid(model, val)
            print(
                f"{ep} {time.time() - t0:.1f}s {np.mean(lossval):.4f} {metric:.4f}",
                text,
                "*" if metric < best else "",
                flush=True,
            )
            if metric < best:
                best = metric
                export(model, output)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    train(args.root, args.output)
