"""Rebuild the shipped weights. Python 3.12, onnx 1.24, numpy 2.5.5.
Use a local directory of upstream ONNX files or download the pinned revisions.
Run from the repo root. Never needed by the app, npm install or Vercel.
"""
import argparse
import gzip
import hashlib
import json
from pathlib import Path
from urllib.request import urlretrieve

import numpy as np
import onnx
from onnx import helper, numpy_helper
from scnet_index import layout

OUT = Path("src/lib/stems/weights")
UMX = {
    "drums": ("47785d6b58acbda9a4db7f37f63703ac512e45aa", "471628e1e48138a634f962a89f622929980cf5485ed0a4e6e648e9dfcd1145d9"),
    "bass": ("1e980d2915fe2c822925b2608d6d8e815d8d90e2", "8931033f04666fdcf300d610579351d74275a6c55dd4346009290c844033726f"),
    "other": ("5b743f7c74e1949ab43ba12077b357850bc75754", "fe62c1d8fb8326c7e68540a675dfa186a2b131f763fb41050ea5e9a9859eb76e"),
    "vocals": ("e06097d3193a4c3168b5ddd2a479a680b1176c16", "f27742bb52b24cb039614dc76d0764e279df3eb2a9d6daa82c6daee3369ec747"),
}


def fetch(path, url, expected):
    if not path.exists():
        urlretrieve("https://huggingface.co/" + url, path)
    if hashlib.sha256(path.read_bytes()).hexdigest() != expected:
        raise ValueError(f"Unexpected model contents: {path}")
    return onnx.load(path)


def save(model, name):
    onnx.checker.check_model(model)
    data = gzip.compress(model.SerializeToString(), compresslevel=9, mtime=0)
    # Keep even the largest asset below 10 MB, including on mobile caches.
    pieces = 2 if name == "scnet" else 1
    for i in range(pieces):
        path = OUT / f"{name}{i}.onnx.bin"
        path.write_bytes(data[i * len(data) // pieces : (i + 1) * len(data) // pieces])


def index_umx():
    # Byte offsets of the exact serialized tensors. This lets the compact
    # worker load the published files without shipping a protobuf parser.
    tables = {}
    for name in UMX:
        data = gzip.decompress((OUT / f"{name}0.onnx.bin").read_bytes())
        graph = onnx.load_model_from_string(data).graph
        tensors = {}
        start = 0
        for t in graph.initializer:
            assert t.raw_data
            offset = data.index(t.raw_data, start)
            tensors[t.name] = [offset, len(t.raw_data)]
            start = offset + len(t.raw_data)
        tables[name] = tensors
    (OUT / "umx.json").write_text(json.dumps(tables, indent=2) + "\n")


def compact(model):
    # Store each FC output column and each directional LSTM gate row with
    # its own symmetric scale. The browser loads these matrices directly.
    g = model.graph
    nodes = []
    for weight in list(g.initializer):
        if len(weight.dims) < 2 or np.prod(weight.dims) < 100000:
            continue
        a = numpy_helper.to_array(weight)
        axis = 0 if len(weight.dims) == 2 else 2
        scale = np.maximum(1e-10, np.abs(a).max(axis=axis, keepdims=True)) / 127
        raw = np.round(a / scale).astype("int8")
        key = weight.name
        g.initializer.remove(weight)
        g.initializer.extend([
            numpy_helper.from_array(raw, key + ".q"),
            numpy_helper.from_array(scale, key + ".scale"),
        ])
        nodes.extend([
            helper.make_node("Cast", [key + ".q"], [key + ".float"], to=onnx.TensorProto.FLOAT),
            helper.make_node("Mul", [key + ".float", key + ".scale"], [key]),
        ])
    for node in reversed(nodes):
        g.node.insert(0, node)


def shorten(model, frames=192):
    # SCNet alternates between time and real-FFT views. Rebuild the four
    # orthonormal DFT matrices and shape constants, keeping learned weights.
    g = model.graph
    bins = frames // 2 + 1
    g.input[0].type.tensor_type.shape.dim[3].dim_value = frames
    phase = (2 * np.pi / frames) * np.arange(bins)[:, None] * np.arange(frames)[None, :]
    for weight in g.initializer:
        a = numpy_helper.to_array(weight)
        if a.dtype == np.int64 and np.any((a == 239) | (a == 476)):
            shape = np.where(a == 239, bins, np.where(a == 476, frames, a))
            weight.CopyFrom(numpy_helper.from_array(shape, weight.name))
        elif a.shape in ((476, 239), (239, 476)):
            matrix = (-np.sin(phase) if a[0, 0] == 0 else np.cos(phase)) / np.sqrt(frames)
            if a.shape == (476, 239):
                matrix = matrix.T
            else:
                matrix[1:-1] *= 2
            weight.CopyFrom(numpy_helper.from_array(matrix.astype("f"), weight.name))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("cache", type=Path)
    cache = parser.parse_args().cache
    cache.mkdir(parents=True, exist_ok=True)
    OUT.mkdir(parents=True, exist_ok=True)
    for name, (rev, digest) in UMX.items():
        model = fetch(cache / (name + ".onnx"),
                      f"MixDirective/open-unmix-umxhq-{name}-onnx/resolve/{rev}/model.onnx", digest)
        compact(model)
        save(model, name)
    index_umx()
    model = fetch(cache / "scnet.int8.onnx",
                  "audiojs/scnet/resolve/e71bcdb42bce1d62b7fae25ba90fcbcf90f73f46/scnet.int8.onnx",
                  "98228931494151762a1c4ab1ec7899a894b1f81fd4a509921a9d2f9bacc50845")
    shorten(model)
    save(model, "scnet")
    (OUT / "scnet.json").write_text(layout(model.SerializeToString()))
