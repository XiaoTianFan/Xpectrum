"""Train Sparks percussion on the 4/4 MIDI split of the Groove MIDI Dataset.

See README.md for license, source, and usage. No recordings are needed.
"""
import argparse
import base64
import csv
from hashlib import sha256
import io
from pathlib import Path
from zipfile import ZipFile

import mido
import numpy as np
import torch
from torch import nn

HASH = '651cbc524ffb891be1a3e46d89dc82a1cecb09a57c748c7b45b844c4841dcc1e'
DRUMS = ((36, 35), (38, 37, 40), (42, 22, 44), (46, 26),
         (51, 59, 53), (49, 55, 57, 52), (43, 58, 45, 47), (50, 48))
VOICE = {pitch: v for v, pitches in enumerate(DRUMS) for pitch in pitches}
STYLE = {'funk': 1, 'soul': 1, 'hiphop': 2, 'jazz': 3, 'neworleans': 3,
         'latin': 4, 'afrocuban': 4, 'reggae': 4}
LAGS = (1, 2, 4, 8, 16)


def encode(data, name, fill):
    midi = mido.MidiFile(file=io.BytesIO(data))
    events = []
    for track in midi.tracks:
        tick = 0
        for msg in track:
            tick += msg.time
            if msg.type == 'note_on' and msg.velocity and msg.note in VOICE:
                step = tick * 4 / midi.ticks_per_beat
                slot = int(step + .5)
                events.append((slot, VOICE[msg.note], msg.velocity / 127, step - slot))
    if not events:
        return
    steps = (max(e[0] for e in events) // 16 + 1) * 16
    y = np.zeros((steps, 24), dtype='f')
    for slot, voice, velocity, shift in events:
        if velocity > y[slot, voice+8]:
            y[slot, voice::8] = (1, velocity, min(.32, max(-.32, shift)))
    x = np.zeros((steps, 67), dtype='f')
    x[:, STYLE.get(name, 0)] = 1
    x[np.arange(steps), 5 + np.arange(steps) % 16] = 1
    hits = y[:, :8].reshape(-1, 16 * 8).sum(1).repeat(16)
    x[np.arange(steps), 21 + np.searchsorted([10, 14, 19, 24], hits)] = 1
    x[:, 26] = fill
    for i, lag in enumerate(LAGS):
        x[lag:, 27+8*i:35+8*i] = y[:-lag, :8]
    keep = hits >= 3
    return x[keep], y[keep]


def corpus(path):
    if sha256(path.read_bytes()).hexdigest() != HASH:
        raise ValueError('Expected groove-v1.0.0-midionly.zip')
    splits = {'train': [], 'validation': [], 'test': []}
    with ZipFile(path) as z:
        rows = csv.DictReader(io.StringIO(z.read('groove/info.csv').decode()))
        for row in rows:
            if row['time_signature'] != '4-4':
                continue
            pair = encode(z.read('groove/' + row['midi_filename']),
                          row['style'].split('/')[0], row['beat_type'] == 'fill')
            if pair and len(pair[0]):
                splits[row['split']].append(pair)
    for split, pairs in splits.items():
        result = tuple(torch.from_numpy(np.concatenate(parts)) for parts in zip(*pairs))
        print(split, len(pairs), len(result[0]), 'steps', flush=True)
        yield result


bce = nn.BCEWithLogitsLoss()


def loss(logits, sample):
    attack, velocity, timing = logits.split(8, dim=1)
    hits, vel, shift = sample.split(8, dim=1)
    distance = (velocity - vel).square() + (timing - shift).square()
    return bce(attack, hits) + .28 * (distance * hits).sum() / hits.sum().clamp_min(1)


def quantize(model):
    result = bytearray()
    with torch.no_grad():
        for layer in model:
            if not isinstance(layer, nn.Linear):
                continue
            scale = layer.weight.abs().amax(dim=1, keepdim=True).clamp_min(1e-8) / 127
            q = (layer.weight / scale).round().to(torch.int8)
            layer.weight.copy_(q * scale)
            result.extend(scale.numpy().astype('<f4').tobytes())
            result.extend(q.numpy().tobytes())
            result.extend(layer.bias.numpy().astype('<f4').tobytes())
    print('Bytes', len(result))
    return base64.b64encode(result).decode()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('dataset', type=Path)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    torch.manual_seed(583)
    torch.set_num_threads(1)
    torch.use_deterministic_algorithms(True)
    (train, y), (val, vy), (test, ty) = corpus(args.dataset)
    model = nn.Sequential(nn.Linear(67, 48), nn.Tanh(), nn.Linear(48, 32),
                          nn.Tanh(), nn.Linear(32, 24))
    opt = torch.optim.AdamW(model.parameters(), lr=.006)
    best = float('inf')
    for epoch in range(22):
        if epoch == 15:
            opt.param_groups[0]['lr'] *= .25
        for idx in torch.randperm(len(train)).split(1024):
            opt.zero_grad(set_to_none=True)
            error = loss(model(train[idx]), y[idx])
            error.backward()
            opt.step()
        with torch.no_grad():
            score = loss(model(val), vy).item()
            print(epoch + 1, 'validation loss', round(score, 5), flush=True)
            if score < best:
                best = score
                state = {k: v.clone() for k, v in model.state_dict().items()}
    model.load_state_dict(state)
    data = quantize(model)
    with torch.no_grad():
        hits = ty[:, :8]
        baseline = torch.logit(y[:, :8].mean(0).clamp(.0001, .9999)).expand_as(hits)
        result = model(test)
        print('Test hit BCE baseline', bce(baseline, hits).item(),
              'quantized network', bce(result[:, :8], hits).item())
        print('Mean absolute velocity and timing error',
              ((result[:, 8:] - ty[:, 8:]).abs() * hits.repeat(1, 2))
              .reshape(-1, 2, 8).sum((0, 2)) / hits.sum())
    args.output.write_text('// Generated by dsp/pattern/train_groove.py from GMD (CC BY 4.0).\n'
                           '// See public/third-party-notices.txt for credits.\n'
                           f"export const GROOVE_WEIGHTS = '{data}';\n")


if __name__ == '__main__':
    main()
