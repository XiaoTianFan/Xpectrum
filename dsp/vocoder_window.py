"""Regenerate the DC and bin-one quadrature weights in elastic.rs.

This offline check requires NumPy. The ordinary WebAssembly build doesn't.
A centered Nuttall window is a short sum of cosines, so its transform is
a weighted sum of shifted sinc functions. For a sinusoid at frequency f
(in FFT bins), fit a signed spectrum from the surrounding 13 samples.
Exclude the ambiguous DC neighborhood, where positive and negative
frequency components cannot be resolved within the analysis window.
"""

import numpy as np


def nuttall(f):
    result = 0.355768 * np.sinc(f)
    for i, weight in enumerate([0.487396, 0.144232, 0.012604], start=1):
        result += 0.5 * weight * (np.sinc(f - i) + np.sinc(f + i))
    return result


freq = np.arange(1.55, 11, 0.01)
freq = np.r_[freq, -freq]
bins = np.arange(-6, 7)
# The FFT input starts half a window before its center.
basis = nuttall(freq[:, None] - bins) * (-1.0) ** bins
for k in (0, 1):
    signed = basis[:, k + 6] * np.sign(freq)
    weights, *_ = np.linalg.lstsq(basis, signed, rcond=None)
    print(np.round(weights, 6).tolist())
