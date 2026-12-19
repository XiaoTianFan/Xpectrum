"""Reproduce the two sets of teacher estimates from the listed FMA excerpts."""

import argparse
import csv
import gzip
import multiprocessing as mp
import subprocess
from pathlib import Path

import numpy as np
import onnxruntime as ort

H = 1024
B = 112
ROOT = Path(__file__).resolve().parents[2]
WEIGHTS = ROOT / "src/lib/stems/weights"


def keys():
    credits = ROOT / "public" / "models" / "LITE-SOURCES.tsv"
    with credits.open(encoding="utf-8") as f:
        rows = list(csv.DictReader(f, delimiter="\t", quoting=csv.QUOTE_NONE))
    assert all(
        row["License"] == "https://creativecommons.org/licenses/by/4.0/" for row in rows
    )
    return [row["FMA id"] for row in rows]


# One bin per channel below ~700 Hz, logarithmic above.
def bands(n=B):
    for i in range(25, 0, -1):
        x = np.array(
            [*range(i), *np.round(np.geomspace(i, 1025, n - i + 1))], dtype="i"
        )
        if np.diff(x).min():
            return x


edges = bands()
lite_window = np.sin(np.arange(2048) * np.pi / 2048).astype("f")


def lite(pcm):
    fr = np.lib.stride_tricks.sliding_window_view(pcm, 2048, axis=-1)[..., ::H, :]
    return np.fft.rfft(fr * lite_window, axis=-1)


def compress(z):
    left, right = z[:, 0], z[:, 1]
    energies = np.abs(np.stack([left + right, left - right], axis=1)) ** 2 * 0.25
    return np.add.reduceat(energies, edges[:-1], axis=-1)


def init(mode, cache):
    global nets, detail
    so = ort.SessionOptions()
    so.intra_op_num_threads = so.inter_op_num_threads = 1
    detail = mode == "detail"
    if detail:
        parts = [(WEIGHTS / f"scnet{i}.onnx.bin").read_bytes() for i in range(2)]
        sources = [gzip.decompress(b"".join(parts))]
    else:
        sources = [
            str(cache / (name + ".onnx"))
            for name in ("drums", "bass", "other", "vocals")
        ]
    nets = [
        ort.InferenceSession(model, sess_options=so, providers=["CPUExecutionProvider"])
        for model in sources
    ]


# Estimate four stereo stems using the original teacher networks. Discard
# boundary frames and retain only band amplitudes in the student's grid.
def predict(pcm):
    n = 4096
    seg = np.lib.stride_tricks.sliding_window_view(
        np.pad(pcm, ((0, 0), (2048, 2048)), mode="reflect"), n, axis=-1
    )[:, ::H]
    t = seg.shape[1]
    mid = pcm.mean(0)
    rms = max(1e-6, np.std(mid), 0.2 * np.mean(pcm**2) ** 0.5)
    win = 1 if detail else np.hanning(n + 1)[:-1].astype("f")
    gain = 1 / 64 / rms if detail else np.clip(0.12 / rms, 0.05, 10)
    z = np.fft.rfft((seg - (mid.mean() if detail else 0)) * win * gain).astype(
        np.complex64
    )

    def run(net, x):
        return net.run(
            None, {net.get_inputs()[0].name: np.ascontiguousarray(x, dtype="f")}
        )[0]

    if detail:
        x = (
            np.ascontiguousarray(z)
            .view("f")
            .reshape(2, t, 2049, 2)
            .transpose(0, 3, 2, 1)
            .reshape(1, 4, 2049, t)
        )
        raw = run(nets[0], x).reshape(4, 2, 2, 2049, t).transpose(0, 1, 4, 3, 2)
        y = np.ascontiguousarray(raw).view(np.complex64).reshape(4, 2, t, 2049)
        y += (z - y.sum(0)) * 0.25
    else:
        x = np.abs(z)[None].transpose(0, 1, 3, 2)
        mags = np.stack([run(net, x)[0] for net in nets], 0).transpose(0, 1, 3, 2)
        y = z * mags / np.maximum(mags.sum(0), 1e-12)
    pred = np.fft.irfft(y) * win / ((4 if detail else 1.5) * gain)
    s = np.zeros((4, 2, (t + 3) * H), "f")
    for k in range(4):
        s[..., k * H : (t + k) * H] += pred[..., k * H : (k + 1) * H].reshape(4, 2, -1)
    return s[..., 6 * H : -6 * H]


def sample(item):
    k, i, mode, clips = item
    path = Path(mode, k + "-" + str(i) + ".npy")
    if path.exists():
        return k
    name = f"{int(k):06d}"
    src = clips / name[:3] / (name + ".mp3")
    pcm = (
        np.frombuffer(
            subprocess.check_output(
                [
                    "ffmpeg",
                    "-loglevel",
                    "error",
                    "-threads",
                    "1",
                    "-i",
                    src,
                    "-ac",
                    "2",
                    "-ar",
                    "44100",
                    "-f",
                    "f32le",
                    "-",
                ]
            ),
            dtype="f",
        )
        .reshape(-1, 2)
        .T
    )
    size = (191 if detail else 319) * H
    if pcm.shape[-1] < size:
        raise ValueError(f"Short clip {src}")
    pos = [0.16, 0.72][i]
    start = int((pcm.shape[-1] - size) * pos)
    x = pcm[:, start : start + size]
    if np.max(np.abs(x)) < 1e-3:
        raise ValueError(f"Silent clip {src}")
    s = predict(x)
    data = compress(lite(s))
    assert np.isfinite(data).all() and data.shape[-1] == B
    np.save(path, np.sqrt(np.maximum(0, data)).astype("e"))
    return k


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("clips", type=Path, help="Extracted fma_medium folder")
    parser.add_argument(
        "cache", type=Path, help="Upstream ONNX cache from stem_models.py"
    )
    parser.add_argument("--jobs", type=int, default=2)
    args = parser.parse_args()
    for mode, parts in [("fast", 1), ("detail", 2)]:
        Path(mode).mkdir(exist_ok=True)
        items = [(k, i, mode, args.clips) for k in keys() for i in range(parts)]
        with mp.Pool(args.jobs, initializer=init, initargs=(mode, args.cache)) as pool:
            for i, k in enumerate(pool.imap(sample, items), 1):
                if i % 20 == 0 or i == len(items):
                    print(mode, i, "of", len(items), flush=True)
