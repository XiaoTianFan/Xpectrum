"""Train and pack the local Lite separator. See docs/STEM-SEPARATION.md.
The list of permitted clips is explicit. Do not scan the source directory.
"""

import gzip
from pathlib import Path

import numpy as np
import torch
import torch.nn.functional as F
from features import B, keys
from torch import nn

torch.manual_seed(2174)
np.random.seed(2174)
torch.set_num_threads(1)


def features(power):
    # ... x time x 2 x bands
    e = power.sum(-2)
    norm = e.sum(-1).mean(-1, keepdim=True).unsqueeze(-1).clamp_min(1.0e-12)
    lo = norm * 1.0e-7
    level = torch.log1p(e * 1.0e5 / norm) * 0.5 - 2.15
    w = torch.sqrt(power[..., 1, :] / (e + lo)) * 3.0 - 1.0
    return torch.cat([level, w], -1)


class Net(nn.Module):
    def __init__(self):
        d, h, layers = 144, 64, 1
        super().__init__()
        self.encoder = nn.Linear(B * 2, d)
        self.lstm = nn.LSTM(d, h, layers, batch_first=True, bidirectional=True)
        self.bridge = nn.Linear(d + 2 * h, d)
        self.head = nn.Linear(d, 4 * B)

    def forward(self, x):
        x = torch.tanh(self.encoder(x))
        y = self.lstm(x)[0]
        a = F.relu(self.bridge(torch.cat([x, y], -1)))
        z = self.head(a)
        return z.view(*a.shape[:-1], 4, B)


class Dataset:
    def __init__(self, mode, size):
        self.mode = mode
        self.block = size
        self.items = {}

    def update(self, ids):
        count = 1 if self.mode == "fast" else 2
        more = sorted(
            Path(self.mode, f"{k}-{part}.npy")
            for k in ids
            for part in range(count)
            if f"{k}-{part}" not in self.items
        )
        if not more:
            return
        for p in more:
            v = np.load(p)
            y = np.transpose(v, (0, 2, 1, 3))
            assert y.shape[1] >= self.block
            y = y.astype("f") ** 2
            norm = np.maximum(1.0e-10, y.sum(axis=(2, 3)).mean(1))
            if norm.sum() < 1e-3:
                continue
            self.items[p.stem] = y / norm.sum()
        if hasattr(self, "data"):
            del self.data
        self.data = torch.from_numpy(np.stack(list(self.items.values()), axis=1))
        z = self.data.sum((-1, -2)).mean(-1)
        self.chances = (z.clamp(max=0.17) + 0.00001).pow(0.90)
        self.frames = self.data.shape[2]
        print(self.mode, self.data.shape, flush=True)

    def batch(self, n):
        k = torch.multinomial(self.chances, n, True)
        offsets = torch.randint(self.frames - self.block + 1, k.shape)
        k[:, : n // 3] = k[2:3, : n // 3].clone()
        offsets[:, : n // 3] = offsets[2:3, : n // 3].clone()
        t = offsets[:, :, None] + torch.arange(self.block)[None, None]
        p = self.data[torch.arange(4)[:, None, None], k[:, :, None], t]
        return p.permute(1, 0, 2, 3, 4)


def mix(p):
    n = p.shape[0]
    b = p.shape[-1]
    # Change relative levels and width. Occasionally isolate or drop parts.
    r = torch.rand(n, 4, 1, 1, 1)
    g = ((torch.rand_like(r) - 0.5) * 3.1).exp()
    norm = p.sum((-1, -2)).mean(-1)[:, :, None, None, None]
    g[n // 3 :] /= (norm[n // 3 :] + 0.016).pow(0.70)
    g *= r > 0.11
    g[:, :1] += 0.001
    tilt = (torch.rand(n, 1, 1, 1, 1) - 0.50) * 2.1
    g = g * torch.exp(tilt * torch.linspace(-1, 1, b)[None, None, None, None, :])
    p = p * g
    p[:, :, :, 1, :] *= (torch.rand(n, 1, 1, 1) * 1.4 + 0.38) ** 2
    p[0 : n // 8, :, :, 1, :] = 0
    power = p.sum(1)
    s = p.sum(-2).transpose(1, 2)
    e = s.sum(-2, True)
    w = (e + 1.0e-10) ** 0.56
    w = w / (w.mean((1, 2, 3), keepdim=True) + 1.0e-8)
    s = s**0.83
    y = s / s.sum(-2, True).clamp_min(1.0e-12)
    return features(power), y, w


def pack(w, b, inputs):
    """Round columns in order of input energy, correcting later columns
    for each rounding error. Calibration happens offline, so inference
    still uses a single scale per row and the same kernel as Open-Unmix.
    See Frantar et al., GPTQ, https://arxiv.org/abs/2210.17323
    """
    w = w.astype("d")
    x = inputs.numpy().reshape(-1, w.shape[1]).astype("d")
    covariance = x.T @ x / len(x)
    covariance += np.eye(len(covariance)) * covariance.diagonal().mean() * 0.01
    order = np.argsort(-covariance.diagonal())
    inverse = np.linalg.inv(covariance[order][:, order])
    factor = np.linalg.cholesky(inverse).T
    remaining = w[:, order].copy()
    limit = 36
    scale = np.maximum(np.abs(w).max(axis=1), 1e-12) / limit
    q = np.zeros_like(w, dtype=np.int8)
    for i, j in enumerate(order):
        q[:, j] = np.rint(remaining[:, i] / scale).clip(-limit, limit)
        delta = (remaining[:, i] - q[:, j] * scale) / factor[i, i]
        remaining[:, i:] -= delta[:, None] * factor[i, i:]
    return scale.astype("<f4").tobytes() + b.astype("<f4").tobytes() + q.tobytes()


@torch.no_grad()
def encode(model):
    # Use a fixed subset of training examples only. Get each layer's
    # input including the previous hidden state in each LSTM direction.
    examples = []
    for key in keys()[1::5]:
        bands = np.load(Path("detail", f"{key}-0.npy")).astype("f")
        examples.append(torch.from_numpy(bands**2).sum(0).transpose(1, 0))
    inputs = features(torch.stack(examples))
    encoded = torch.tanh(model.encoder(inputs))
    hidden = model.lstm(encoded)[0]
    joined = torch.cat([encoded, hidden], -1)
    bridge = model.bridge(joined).relu()

    a = {k: v.numpy() for k, v in model.state_dict().items()}

    def layer(k, src):
        return pack(a[k + ".weight"], a[k + ".bias"], src)

    ret = layer("encoder", inputs)
    for suffix, previous in [
        ("0", hidden[:, :-1, :64]),
        ("0_reverse", hidden[:, 1:, 64:]),
    ]:
        w, r, b, c = (
            a["lstm." + k + "_l" + suffix]
            for k in ["weight_ih", "weight_hh", "bias_ih", "bias_hh"]
        )
        ret += pack(w, b + c, encoded) + pack(r, np.zeros_like(b), previous)
    ret += layer("bridge", joined) + layer("head", bridge)
    assert len(ret) == 256512
    return gzip.compress(ret, compresslevel=9, mtime=0)


def train():
    # Gradually expand the pool of excerpts, then increase the share of
    # supervision from SCNet. Start from newly initialized weights.
    stages = {0: 163, 8000: 253, 17000: 351}
    ids = keys()
    assert len(set(ids)) == 351
    total = 25000
    fast = Dataset("fast", 64)
    detail = Dataset("detail", 64)
    net = Net()
    optimizer = torch.optim.AdamW(net.parameters(), lr=0.002, weight_decay=0.01)
    scheduler = torch.optim.lr_scheduler.OneCycleLR(
        optimizer,
        0.0024,
        total_steps=total,
        pct_start=0.075,
        div_factor=4,
        final_div_factor=8,
    )
    for i in range(total):
        if i in stages:
            fast.update(ids[: stages[i]])
            detail.update(ids[: stages[i]])
        dataset = detail if np.random.rand() < 0.35 + 0.55 * (i / total) else fast
        x, y, w = mix(dataset.batch(12))
        optimizer.zero_grad(set_to_none=True)
        output = net(x)
        loss = (-(output.log_softmax(2) * y).sum(2, True) * w).mean()
        loss.backward()
        nn.utils.clip_grad_norm_(net.parameters(), 5)
        optimizer.step()
        scheduler.step()
        if (i + 1) % 1000 == 0:
            print(i + 1, round(loss.item(), 4), flush=True)
            torch.save(net.state_dict(), "lite-state.pt")
    Path("lite.bin").write_bytes(encode(net))


if __name__ == "__main__":
    train()
