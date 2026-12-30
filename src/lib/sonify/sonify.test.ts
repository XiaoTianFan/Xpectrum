import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { SelectionArea } from '../../store';
import { fft } from '../fft';
import { medium } from './classify';
import {
  defaults,
  pitchAt,
  rowAt,
  validate,
  type Raster,
  type Edit,
  type Settings,
  type Field,
  type Material,
} from './model';
import { grayscale, imageMap } from './image';
import { film, frameHeight, frameWidth, measureFrame, videoMap } from './videoMap';
import { checkText, pulses, units } from './text';
import { render } from './render';

const settings = (changes: Partial<Settings> = {}) => ({ ...defaults('image'), seconds: 0.5, ...changes });
const noop = () => {};
function image(get: (x: number, y: number) => number, w = 64, h = 64): Raster {
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = 4 * (y * w + x);
      rgba[i] = rgba[i + 1] = rgba[i + 2] = get(x, y);
      rgba[i + 3] = 255;
    }
  return { kind: 'image', width: w, height: h, rgba };
}
const white = image(() => 255),
  black = image(() => 0);
function play(material: Material, params: Partial<Settings> = {}, edit?: Edit) {
  return render({ material, settings: { ...defaults(material.kind), seconds: 0.5, ...params }, edit });
}
const rms = (a: Float32Array) => Math.sqrt(a.reduce((n, x) => n + x * x, 0) / a.length);
function dominant(a: Float32Array, start = 3000, n = 8192) {
  const re = Float64Array.from(
    a.subarray(start, start + n),
    (x, i) => x * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n)),
  );
  const im = new Float64Array(n);
  fft(re, im);
  let peak = 0,
    best = 0;
  for (let i = 0; i < n / 2; i++) {
    const p = re[i] ** 2 + im[i] ** 2;
    if (p > peak) {
      peak = p;
      best = i;
    }
  }
  return (best * 48000) / n;
}

test('route image, video and text names, while keeping unfiltered WAV and session import', () => {
  const type = (name: string, type = '') => medium({ name, type });
  for (const name of ['cam.HEIC', 'some.jpeg', 'a.jFiF', 'a.WEBP', 'app.svg']) assert.equal(type(name), 'image');
  for (const name of ['take.MOV', 'picture.MP4', 'cam.webm', 'some.3gp']) assert.equal(type(name), 'video');
  for (const name of ['words.txt', 'notes.MD', 'words.VTT', 'notes.CSV']) assert.equal(type(name), 'text');
  assert.equal(type('no-extension', 'text/plain;charset=utf-8'), 'text');
  assert.equal(type('mux', 'video/quicktime'), 'video');
  for (const name of ['session.xpectrum', 'A.WAV', 'a.m4a', 'a.flac', 'a.mp3', 'a.midi'])
    assert.equal(type(name, 'text/plain'), undefined);
});

test('eight tonal projections, black transparency and inverted brightness', () => {
  assert.equal(grayscale(255, 0, 0, 'red'), 1);
  assert.equal(grayscale(255, 0, 0, 'blue'), 0);
  assert.equal(grayscale(255, 128, 0, 'green'), 128 / 255);
  assert.equal(grayscale(255, 0, 0, 'luma'), 0.2126);
  assert.equal(grayscale(255, 0, 0, 'mean'), 1 / 3);
  assert.equal(grayscale(255, 0, 0, 'lightness'), 0.5);
  assert.equal(grayscale(128, 128, 128, 'saturation'), 0);
  assert.ok(Math.abs(grayscale(128, 128, 128, 'linear') - 0.21586) < 0.0001);
  const clear = image(() => 0);
  for (let i = 3; i < clear.rgba.length; i += 4) clear.rgba[i] = 0;
  assert.equal(play(clear, { invert: true }).peak, 0);
  assert.equal(play(black).peak, 0);
  assert.equal(play(white, { invert: true }).peak, 0);
  assert.ok(play(black, { invert: true }).peak > 0.1);
});

test('frequency and vertical coordinate are reciprocal for all three scales', () => {
  for (const scale of ['linear', 'mel', 'log'] as const) {
    const s = settings({ scale, low: 20, high: 20000 });
    for (let i = 0; i <= 100; i++) assert.ok(Math.abs(rowAt(pitchAt(i / 100, s), s) - i / 100) < 1e-10);
  }
});

test('diagonal scan direction, fine lines, boundaries, duration and mono fold', () => {
  const picture = image((x, y) => (y === (x < 32 ? 55 : 7) ? 255 : 0));
  const out = play(picture, { low: 200, high: 6600, scale: 'linear', seconds: 1, width: 0 });
  const [left] = out.planes;
  assert.equal(left.length, 48000);
  assert.equal(out.planes.length, 1);
  assert.ok(left[0] === 0 && left.at(-1) === 0);
  assert.ok(out.peak > 0.2 && out.peak <= 0.70001);
  assert.ok(Math.abs(dominant(left) - 1050) < 85);
  assert.ok(Math.abs(dominant(left, 32000) - 5850) < 85);
  assert.deepEqual(
    play(picture, { low: 200, high: 6600, scale: 'linear', seconds: 1, width: 0 }).planes[0],
    left,
  );
});

test('Sobel only sounds out transitions; a flat wavetable or FFT is silent', () => {
  assert.equal(play(white, { mapping: 'edges' }).peak, 0);
  assert.equal(play(white, { mapping: 'fft' }).peak, 0);
  assert.equal(play(white, { mapping: 'wave' }).peak, 0);
  const map = imageMap(
    image((x) => (x >= 32 ? 200 : 50)),
    settings({ mapping: 'edges' }),
    noop,
  );
  assert.ok(map.energy[31 * 64 + 3] > 0.5);
  assert.equal(map.energy[40 * 64 + 3], 0);
  assert.equal(map.energy[12], 0);
});

test('2D FFT maps stripe period to pitch in either orientation and ignores global brightness', () => {
  const stripes = (period: number, vertical = false) =>
    image((x, y) => 120 + 90 * Math.cos(((vertical ? x : y) * 2 * Math.PI) / period), 128, 128);
  const dominantRow = (map: Field) => {
    const col = map.energy.subarray(
      Math.floor(map.width / 2) * map.height,
      (Math.floor(map.width / 2) + 1) * map.height,
    );
    return col.indexOf(Math.max(...col));
  };
  const s = settings({ mapping: 'fft', tile: 64, scale: 'linear', low: 100, high: 6400 });
  assert.equal(dominantRow(imageMap(stripes(16), s, noop)), 3);
  assert.equal(dominantRow(imageMap(stripes(4), s, noop)), 15);
  assert.equal(dominantRow(imageMap(stripes(4, true), s, noop)), 15);
  const split = image((x, y) => 120 + 80 * Math.cos(((x < 64 ? x : y) * Math.PI) / 2), 128, 128);
  for (const focus of ['vertical', 'horizontal'] as const) {
    const map = imageMap(split, { ...s, focus }, noop);
    const at = (x: number) => map.energy[Math.floor(map.width * x) * map.height + 15];
    assert.ok(focus === 'horizontal' ? at(0.75) > 5 * at(0.25) : at(0.25) > 5 * at(0.75));
  }
  const slow = dominant(play(stripes(16), s).planes[0]),
    fast = dominant(play(stripes(4), s).planes[0]);
  assert.ok(fast > slow * 2.5, slow + ' → ' + fast);
});

test('column wavetable has predictable fundamental, limited harmonics and minimal DC', () => {
  const curve = image((_, y) => 125 + 98 * Math.cos((y * Math.PI) / 63) + 20 * Math.sin((31 * y * Math.PI) / 63));
  const result = play(curve, { mapping: 'wave', low: 20, fundamental: 375, high: 2500, width: 0 });
  const samples = result.planes[0];
  assert.ok(Math.abs(dominant(samples) - 375) < 6);
  assert.ok(Math.abs(samples.reduce((s, v) => s + v, 0) / samples.length) < 1e-4);
  assert.ok(rms(samples) > 0.07);
});

const frame = (left: number, color = [255, 100, 0]) => {
  const bytes = new Uint8ClampedArray(frameWidth * frameHeight * 4);
  for (let y = 40; y < 65; y++)
    for (let x = left; x < left + 16; x++) {
      const p = (y * frameWidth + x) * 4;
      bytes[p] = color[0];
      bytes[p + 1] = color[1];
      bytes[p + 2] = color[2];
      bytes[p + 3] = 255;
    }
  return bytes;
};
test('motion distinguishes a still from a moving subject, including changes of position', () => {
  const f = film(18, 1);
  const a = frame(10);
  for (let i = 0; i < 18; i++) measureFrame(f, i, a, i ? a : undefined);
  assert.equal(play(f).peak, 0);
  assert.ok(play(f, { mapping: 'exposure' }).peak > 0.1);
  assert.ok(play(f, { mapping: 'hue' }).peak > 0.1);
  assert.ok(play(f, { mapping: 'slit', slit: 12 }).peak > 0.1);
  assert.equal(play(f, { mapping: 'slit', slit: 85 }).peak, 0);
  const moving = film(18, 1);
  let last: Uint8ClampedArray;
  for (let i = 0; i < 18; i++) {
    const next = frame(2 + 6 * i);
    measureFrame(moving, i, next, last);
    last = next;
  }
  const map = videoMap(moving, defaults('video'));
  assert.ok(map.pan[2 * frameHeight + 52] < -0.6);
  assert.ok(map.pan[16 * frameHeight + 52] > 0.5);
  const [l, r] = play(moving, { width: 100, seconds: 1 }).planes;
  assert.ok(rms(l.subarray(3600, 12500)) > rms(r.subarray(3600, 12500)) * 1.6);
  assert.ok(rms(l.subarray(35000, 44500)) * 1.6 < rms(r.subarray(35000, 44500)));
});
test('Unicode segmentation, stable word identity, pauses, and literal UTF-8 bits', () => {
  const words = units('cafe\u0301, Café! 🌧️ 雨', 'word');
  assert.equal(words[0].label, 'café');
  assert.ok(words[1].rest);
  assert.equal(units('👩‍💻', 'grapheme').length, 1);
  const s = defaults('text');
  const { list, note } = pulses('café! Café', s, 2);
  assert.equal(note, '2 tokens');
  assert.equal(list[0].hz, list.find((v) => v.start > 0.1).hz);
  const spaced = pulses('one! two', s, 3),
    unspaced = pulses('one two', s, 3);
  assert.ok(spaced.list.find((v) => v.start > 0.1).start > unspaced.list.find((v) => v.start > 0.1).start);
  const bytes = pulses('A雨', { ...s, mapping: 'bits' }, 2);
  assert.equal(bytes.note, '4 UTF-8 bytes');
  assert.deepEqual(
    bytes.list.filter((v) => v.start === 0).map((v) => v.hz),
    [pitchAt(0.5 / 8, s), pitchAt(6.5 / 8, s)],
  );
  assert.throws(() => pulses('x'.repeat(155), { ...s, mapping: 'bits' }, 0.5), /Too much text/);
  assert.throws(() => checkText('\0bad'), /plain text/);
  assert.throws(() => checkText('x'.repeat(32769)), /32,768/);
});
test('reject incompatible mappings, invalid ranges and nonfinite controls before allocating', () => {
  assert.throws(() => validate('image', settings({ mapping: 'tones' }), 48000), /mapping/);
  assert.throws(() => validate('video', { ...defaults('video'), high: 6000 }, 11025), /frequency range/);
  for (const patch of [
    { low: 1200, high: 1200 },
    { seconds: 301 },
    { seconds: NaN },
    { contrast: Infinity },
    { width: -1 },
  ])
    assert.throws(() => validate('image', settings(patch), 48000));
});

const timeRegion = (
  startX: number,
  endX: number,
  channels: SelectionArea['channels'] = 'all',
): SelectionArea => ({ type: 'time', startX, endX, startY: 0, endY: 1, id: String(startX), channels });
function target(regions: SelectionArea[] = [], inverted = false, rate = 48000): Edit {
  const length = rate;
  const dry = [1, 0.6].map((scale) =>
    Float32Array.from(
      { length },
      (_, i) =>
        scale *
        (0.2 * Math.sin((2 * Math.PI * i * 750) / rate) + 0.17 * Math.cos((2 * Math.PI * i * 12000) / rate)),
    ),
  );
  return { start: 0, length, dry, rate, regions, inverted, hardness: 100 };
}
function component(a: Float32Array, rate: number, hz: number) {
  let x = 0,
    y = 0;
  for (let i = rate / 4; i < rate * 0.75; i++) {
    const phase = (2 * Math.PI * hz * i) / rate;
    x += a[i] * Math.cos(phase);
    y += a[i] * Math.sin(phase);
  }
  return (Math.hypot(x, y) * 4) / rate;
}
test('white is transparent, black attenuates only the chosen frequency range, at the original sample rate', () => {
  for (const rate of [48000, 96000]) {
    const clip = target([], false, rate),
      params = { output: 'mask', low: 250, high: 4000, depth: 24 } as const;
    const pass = play(white, params, clip);
    assert.deepEqual(pass.planes, clip.dry);
    const result = play(black, params, clip);
    assert.equal(result.rate, rate);
    assert.equal(result.planes[0].length, rate);
    assert.ok(Math.abs(component(result.planes[0], rate, 750) / 0.2 - 10 ** (-24 / 20)) < 0.001);
    assert.ok(Math.abs(component(result.planes[0], rate, 12000) - 0.17) < 0.0001);
    assert.deepEqual(play(black, { ...params, depth: 0 }, clip).planes, clip.dry);
  }
});
test('gaps, channel scope, inverted selections and original PCM are preserved in both edit paths', () => {
  for (const output of ['mask', 'layer'] as const)
    for (const inverted of [true, false]) {
      const clip = target([timeRegion(0.125, 0.25, [0]), timeRegion(0.5, 0.875, [0])], inverted);
      const before = clip.dry.map((v) => v.slice());
      const { planes } = play(output === 'mask' ? black : white, { output }, clip);
      assert.deepEqual(clip.dry, before);
      const ch = planes[0];
      let changed = 0,
        invalid = 0;
      for (let i = 0; i < ch.length; i++)
        if (ch[i] !== before[0][i]) {
          const t = i / ch.length;
          if (((t >= 0.125 && t < 0.25) || (t >= 0.5 && t < 0.875)) === inverted) invalid++;
          changed++;
        }
      assert.equal(invalid, 0);
      assert.ok(changed > 15000);
      if (inverted) assert.ok(rms(planes[1].map((v, k) => v - before[1][k])) > 0.01);
      else assert.deepEqual(planes[1], before[1]);
    }
});
test('frequency-only selection intersects a layer, preserving frequencies above the selected bottom half', () => {
  const clip = target([{ ...timeRegion(0, 1), type: 'frequency', startY: 0.5, endY: 1 }]);
  clip.dry.forEach((p) => p.fill(0));
  const { planes } = play(white, { output: 'layer', high: 16000 }, clip);
  const low = dominant(planes[0]);
  assert.ok(low > 0 && low < 4000);
  const re = planes[0].slice(10000, 10000 + 8192).map((x, i) => x * (1 - Math.cos((2 * Math.PI * i) / 8192)));
  fft(re, new Float32Array(re.length));
  assert.ok(rms(re.subarray(1900, 3000)) < rms(re.subarray(40, 400)) * 0.001);
});
test('text and wavetable masks follow the synthesized partials, and layering keeps float over-range', () => {
  const clip = target();
  const mask = { output: 'mask', depth: 36 } as const;
  for (const result of [
    play({ kind: 'text', text: 'two words' }, { ...mask, mapping: 'tones' }, clip),
    play(
      image((x, y) => y * 4),
      { ...mask, mapping: 'wave', fundamental: 230 },
      clip,
    ),
  ]) {
    assert.equal(result.planes[0].length, clip.length);
    assert.ok(rms(result.planes[0]) < rms(clip.dry[0]));
    assert.ok(Number.isFinite(result.peak));
  }
  clip.dry[0].fill(0.98);
  const layered = play(white, { output: 'layer', level: 6 }, clip);
  assert.ok(layered.peak > 1);
  assert.ok(layered.planes[0].some((n) => n > 1));
});

test('a single traced voice follows a high-contrast shape and resets to silence in a gap', () => {
  const landscape = image((x, y) => (x > 26 && x < 38 ? 0 : y === Math.floor(52 - x * 0.65) ? 255 : 0));
  const [line] = play(landscape, {
    trace: true,
    bands: 1,
    width: 0,
    seconds: 1,
    scale: 'linear',
    low: 200,
    high: 6600,
  }).planes;
  assert.ok(dominant(line, 3500, 2048) < 2300);
  assert.ok(dominant(line, 40960, 2048) > 4600);
  assert.equal(rms(line.subarray(22000, 26000)), 0);
  assert.ok(line.every(Number.isFinite));
  assert.equal(play(black, { trace: true }).peak, 0);
});

test('reused FFT analysis matches a fresh render when mapping or texture controls change', () => {
  const material = image((x, y) => 105 + 90 * Math.sin(0.5 * x + 0.1 * y), 128, 128);
  const cache: import('./render').RenderCache = {};
  const compare = (patch: Partial<Settings>) => {
    const request = { material, settings: settings({ mapping: 'fft', seconds: 0.16, ...patch }) };
    const warm = render(request, noop, cache);
    const cold = render(request);
    assert.deepEqual(warm.planes, cold.planes);
    assert.deepEqual(warm.chart, cold.chart);
    assert.deepEqual(warm.image, cold.image);
    return cache.texture;
  };
  const original = compare({});
  assert.ok(original);
  assert.equal(compare({ contrast: 1.55, high: 6600, seconds: 0.2 }), original);
  const tiles = compare({ tile: 32 });
  assert.notEqual(tiles, original);
  assert.notEqual(compare({ tile: 32, focus: 'horizontal' }), tiles);
});

test('tone masks share attenuation across channels regardless of the last stereo width', () => {
  const clip = target();
  clip.dry[1].set(clip.dry[0]);
  const phrase = { kind: 'text', text: 'Wind sky. Sky wind.' } as const;
  const p = { output: 'mask', mapping: 'tones' } as const;
  const a = play(phrase, { ...p, width: 100 }, clip);
  const b = play(phrase, { ...p, width: 0 }, clip);
  assert.deepEqual(a.planes[0], a.planes[1]);
  assert.deepEqual(a.planes, b.planes);
  assert.ok(!a.unchanged);
});

test('file decoding preserves whitespace and combining marks with UTF-16 or UTF-8 BOM', async () => {
  const { readText } = await import('./sources');
  const signal = new AbortController().signal;
  const raw = '  A\u030a. 風。\n';
  const le = Buffer.from('\ufeff' + raw, 'utf16le');
  for (const data of [le, Buffer.from(le).swap16(), Buffer.from('\ufeff' + raw, 'utf8')]) {
    assert.equal(await readText(new File([data], 'rain.txt'), signal), raw);
  }
  await assert.rejects(() => readText(new File([new Uint8Array([0xf1, 0xff])], 'bad.txt'), signal), /UTF-8/);
});
