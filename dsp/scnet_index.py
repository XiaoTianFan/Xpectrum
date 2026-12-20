"""Map the pinned 192-frame SCNet graph to the native kernel's layer order.

Emit byte ranges and axis permutations, keeping the existing compressed
model files intact. The ONNX graph is never parsed in a browser.
"""

import json

import numpy as np
import onnx
from onnx import numpy_helper


def layout(data):
    g = onnx.load_model_from_string(data).graph
    base = np.frombuffer(data, dtype="u1")
    arrays = {}
    seek = 0
    for t in g.initializer:
        a = numpy_helper.to_array(t)
        assert t.raw_data
        start = data.index(t.raw_data, seek)
        arrays[t.name] = np.frombuffer(
            data, offset=start, count=a.size, dtype=a.dtype
        ).reshape(a.shape)
        seek = start + len(t.raw_data)

    nodes = {key: n for n in g.node for key in n.output}
    ops = []
    size = 0

    def offset(v):
        return v.ctypes.data - base.ctypes.data

    def put(a, add=None):
        nonlocal size
        a = a.squeeze()
        start = offset(a)
        assert start >= 0 and start + a.nbytes <= len(data)
        shape = list(a.shape)
        stride = list(a.strides)
        width = a.itemsize
        assert width in (1, 2, 4)
        if add is not None:
            assert (
                a.flags.c_contiguous
                and add.flags.c_contiguous
                and width == 4
                and a.size == add.size
            )
            ops.append(["sum", start, offset(add), a.size])
        elif a.flags.c_contiguous and width != 2:
            ops.append(["copy", start, a.nbytes])
        else:
            assert a.ndim <= 4
            while len(shape) < 4:
                shape.append(1)
                stride.append(0)
            ops.append(["permute", start, width, *shape, *stride])
        size += a.size * (1 if width == 1 else 4)

    def zeros(n):
        nonlocal size
        ops.append(["skip", 4 * n])
        size += n * 4

    def weights(name):
        if name in arrays:
            return arrays[name], None
        op = nodes[name]
        if op.op_type == "Cast":
            return arrays[op.input[0]], None
        assert op.op_type == "Mul" and nodes[op.input[0]].op_type == "Cast"
        return arrays[nodes[op.input[0]].input[0]], arrays[op.input[1]]

    def conv(index, up=False):
        nonlocal size
        n = g.node[index]
        assert n.op_type == ("ConvTranspose" if up else "Conv")
        w, scale = weights(n.input[1])
        bias = arrays[n.input[2]]
        # Flatten frequency, time, then channels. The decoder produces a
        # separate row per output frequency tap before overlap-add.
        if up:
            put(bias)
            w = w[:, :, :, 0].transpose(2, 1, 0)
        else:
            w = w.transpose(0, *range(2, w.ndim), 1)
        ops.append(["type", int(scale is not None)])
        size += 4
        if scale is not None:
            for _ in range(w.shape[0] if up else 1):
                put(scale)
        if up:
            zeros(w.shape[0] * bias.size)
        else:
            put(bias)
        if scale is None:
            w = np.moveaxis(w, -1, 0) if up else np.moveaxis(w, 0, -1)
        put(w)

    def affine(index):
        for j in (index, index + 1):
            put(arrays[g.node[j].input[1]])

    for stage in range(3):
        start = 161 + stage * 224
        for j in range(3):
            conv(start + j * 3)
        k = start + 18
        for count in (3, 2, 1):
            for _ in range(count):
                affine(k)
                conv(k + 2)
                for name in g.node[k + 6].input[1:]:
                    put(arrays[name])
                affine(k + 16)
                conv(k + 20)
                k += 31
            k += 9
        conv(start + 221)
    # The 192-frame SCNet uses fixed orthonormal Fourier matrices.
    # Verify the sign, scaling, and endpoint convention at pack time.
    # Compute them with a mixed-radix transform in the browser.
    phase = np.outer(np.arange(97), np.arange(192)) * (-2j * np.pi / 192)
    forward = np.exp(phase) / np.sqrt(192)
    inverse = forward.T.copy()
    inverse[:, 1:-1] *= 2
    for node, matrix in zip(
        (885, 886, 943, 945), (forward.real, forward.imag, inverse.real, inverse.imag)
    ):
        np.testing.assert_allclose(arrays[g.node[node].input[1]].T, matrix, rtol=0, atol=1e-8)
    for layer, i in enumerate(j for j, n in enumerate(g.node) if n.op_type == "LSTM"):
        affine(i - (7 if layer % 2 else 6))
        n = g.node[i]
        h = arrays[n.input[3]].shape[1] // 8
        for direction in range(2):
            for branch in (1, 2):
                w, scale = weights(n.input[branch])
                b = arrays[n.input[3]][direction]
                # ONNX orders LSTM gates as input, output, forget, cell.
                slices = (slice(0, h), slice(2 * h, 4 * h), slice(h, 2 * h))
                for rows in slices:
                    put(scale[direction, rows])
                if branch == 1:
                    for rows in slices:
                        put(b[rows], b[4 * h :][rows])
                else:
                    zeros(4 * h)
                for rows in slices:
                    put(w[direction, rows])
        w, scale = weights(g.node[i + 4].input[1])
        put(scale)
        put(arrays[g.node[i + 5].input[0]])
        put(w.T)
    for k in (1182, 1199, 1216):
        conv(k)
        for gap in (5, 8, 11):
            conv(k + gap, up=True)
    assert size == 11202544
    return json.dumps({"bytes": size, "ops": ops}, separators=(",", ":")) + "\n"
