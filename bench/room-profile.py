"""Offline experiment with measured room responses and clean speech.

Usage: python bench/room-profile.py /path/to/real_rirs_isotropic_noises /path/to/test
See docs/WHOLE-TRACK.md for the datasets and interpretation. No downloads.
"""

import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory

import numpy as np
from scipy import signal
from scipy.io import wavfile


def response(path):
    rate, h = wavfile.read(path)
    assert rate == 16000, path
    if h.ndim == 1:
        h = h[:, None]
    h = h.astype(float)
    h /= max(1.0, abs(h).max())
    # DC/infra-bass can dominate the last seconds of the energy integral.
    filt = signal.butter(3, 95, btype="high", fs=rate, output="sos")
    h = signal.sosfilt(filt, h, axis=0)
    h = h[max(0, np.argmax(np.max(abs(h), axis=1)) - int(rate * 0.002)) :]
    return h / np.linalg.norm(h) * np.sqrt(h.shape[1])


def reference(h, rate=16000):
    # Independent T20 reference from the actual (unobserved by Xpectrum)
    # impulse. Reject bands with insufficient dynamic range or a poor fit.
    times = []
    for center in (500, 1000, 2000):
        filt = signal.butter(4, [center * 0.707, center * 1.414], btype="bandpass", fs=rate, output="sos")
        p = (signal.sosfilt(filt, h, axis=0) ** 2).mean(1)
        floor = np.mean(p[-int(rate * 0.05) :])
        e = np.cumsum((p - floor)[::-1])[::-1]
        first = int(0.014 * rate)
        if e[first] < 1e-6:
            continue
        db = 10 * np.log10(np.maximum(1e-15, e / e[first]))
        a = first + np.argmax(db[first:] < -5)
        b = first + np.argmax(db[first:] < -25)
        if b - a < 0.027 * rate:
            continue
        t = np.arange(a, b) / rate
        fit = np.polyfit(t, db[a:b], 1)
        if fit[0] < 0 and np.std(db[a:b] - np.polyval(fit, t)) <= 1.8:
            times.append(-60000 / fit[0])
    return np.median(times) if len(times) >= 2 else 0


def speech(files, offset):
    samples = []
    for path in files[offset::8]:
        rate, x = wavfile.read(path)
        assert rate == 24000 and x.ndim == 1, path
        samples.extend(signal.resample_poly(x.astype(float) / 32768, 2, 3))
        samples.extend([0.0] * 1256)
        if len(samples) >= 160000:
            break
    x = np.asarray(samples[:160000])
    assert len(x) == 160000
    return x / np.std(x) * 0.065


def measure(paths, files, offset):
    with TemporaryDirectory() as folder:
        truth = []
        for i, path in enumerate(paths):
            h = response(path)
            truth.append(round(reference(h)))
            source = speech(files, i + offset)
            # Score against the direct path and first 44 ms. The estimator
            # and both renderers see only the wet channel.
            wet = signal.fftconvolve(source, h[:, 0])[: len(source)]
            target = signal.fftconvolve(source, h[:704, 0])[: len(source)]
            np.stack([target, wet]).astype("<f4").tofile(Path(folder) / f"{i}.pcm")
        cmd = ["node", "--import", "tsx", str(Path(__file__).with_suffix(".mjs")), folder, str(len(paths))]
        results = subprocess.check_output(cmd, text=True)
    estimates, old, new = np.array(json.loads(results)).T
    ok = (estimates > 0) & (np.array(truth) > 0)
    error = abs(estimates[ok] - np.array(truth)[ok])
    print(f"Usable pairs {sum(ok)}/{len(paths)}. Median absolute error {np.median(error):.1f} ms.")
    print(f"Mean late-error reduction (all) manual {old.mean():.2f} dB, learned {new.mean():.2f} dB.")
    print(f"Improved on manual in {sum(new > old)}/{len(paths)}. Worst learned result {min(new):.3f} dB.")


if __name__ == "__main__":
    rooms, recordings = map(Path, sys.argv[1:])
    files = sorted(recordings.glob("*.wav"))
    assert len(files) == 455, "Use the 455 speech test files, one per utterance."
    air = sorted(rooms.glob("air_type1_air_*.wav"))
    extra = sorted(p for p in rooms.glob("*_rir_*.wav") if p.name.startswith(("RVB2014_", "RWCP_")))
    assert len(air) == 107 and len(extra) == 218, (len(air), len(extra))
    print("AIR")
    measure(air, files, 0)
    print("RVB2014 and RWCP")
    measure(extra, files, 165)
