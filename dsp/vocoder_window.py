"""Regenerate the DC and bin-one quadrature weights in elastic.rs.

This offline check requires NumPy. The ordinary WebAssembly build doesn't.
A centered Nuttall window is a short sum of cosines, so its transform is
a weighted sum of shifted sinc functions. For a sinusoid at frequency f
(in FFT bins), fit a signed spectrum from the surrounding 19 samples.
Exclude the ambiguous DC neighborhood, where positive and negative
frequency components cannot be resolved within the analysis window.
"""

import numpy as np


def nuttall(f):
    result = 0.355768 * np.sinc(f)
    for i, weight in enumerate([0.487396, 0.144232, 0.012604], start=1):
        result += 0.5 * weight * (np.sinc(f - i) + np.sinc(f + i))
    return result


freq = np.arange(1.55, 22, 0.005)
freq = np.r_[freq, -freq]
bins = np.arange(-9, 10)
# The FFT input starts half a window before its center.
basis = nuttall(freq[:, None] - bins) * (-1.0) ** bins
# Give the overlapping main lobes more weight. A small diagonal
# penalty bounds gain outside the fitted band (especially at DC).
weights = np.where(abs(freq) < 4, 2, 1)
target = basis[:, 9:11] * np.sign(freq)[:, None]
gram = basis.T @ (basis * weights[:, None]) + 1e-5 * np.eye(len(bins))
coeff = np.linalg.solve(gram, basis.T @ (target * weights[:, None]))
for column in coeff.T:
    print(np.round(column, 9).tolist())
