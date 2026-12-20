//! SCNet in frequency, time, channel order. Convolutions gather one
//! frequency slice at a time, regardless of source length.
//! The matching scnet_index.py layout is in traversal order. Each step
//! consumes only its own parameters.
//! A job supplies 192 time frames of stereo spectra, with real and imaginary
//! parts stored in four planes. It returns four sources in the same format.
// The SCNet path batches both LSTM directions, including recurrent state.
#[allow(dead_code)]
mod fourier;
#[allow(dead_code)]
mod matrix;
mod packed;
mod resample;
mod simd;
mod spectral;

use matrix::Params;
use packed::Packed;
use std::cell::RefCell;

fn sigmoid(v: f32) -> f32 {
    1. / (1. + (-v).exp())
}

#[derive(Default)]
struct Engine {
    weights: Vec<f32>,
    input: Vec<f32>,
    output: Vec<f32>,
    skip: Vec<Vec<f32>>,
    offset: usize,
    plan: Option<fourier::Plan>,
    banks: [resample::Bank; 2],
}

thread_local! { static STATE:RefCell<Engine> = RefCell::default(); }

#[no_mangle]
pub fn model(bytes: usize) -> *mut f32 {
    STATE.with_borrow_mut(|s| {
        let w = &mut s.weights;
        w.resize(bytes / 4, 0.);
        w.as_mut_ptr()
    })
}

#[no_mangle]
pub fn input(n: usize) -> *mut f32 {
    STATE.with_borrow_mut(|s| {
        s.input.resize(n, 0.);
        s.input.as_mut_ptr()
    })
}

// The model reads its spectrum from input and writes four estimates
// into output. Keep those tensors in one heap throughout the 24 steps.
#[no_mangle]
pub fn sc_analyse(channels: usize, mean: f64, gain: f64) -> *const f32 {
    STATE.with_borrow_mut(|s| {
        assert_eq!(s.input.len(), channels * (T - 1) * spectral::H);
        let plan = s
            .plan
            .get_or_insert_with(|| fourier::Plan::new(spectral::N));
        s.output.resize(s.input.len(), 0.);
        for (v, &a) in s.output.iter_mut().zip(&s.input) {
            *v = ((a as f64 - mean) * gain) as f32;
        }
        spectral::analyse::<false>(plan, &s.output, &mut s.input, channels, 1.);
        s.input.as_ptr()
    })
}

#[no_mangle]
pub fn sc_synthesise(channels: usize, gain: f32) -> *const f32 {
    STATE.with_borrow_mut(|s| {
        let count = 4 * spectral::B * T;
        assert_eq!(s.input.len(), count);
        assert_eq!(s.output.len(), count * 4);
        let plan = s.plan.as_ref().unwrap();
        // Orthogonal projection onto the original mixture. Only three
        // sources are stored. Other is the residual at the source rate.
        let [a, b, c, d] = s.output.as_chunks_mut::<{ 4 * spectral::B * T }>().0 else {
            unreachable!()
        };
        for i in 0..count {
            let diff =
                (s.input[i] as f64 - a[i] as f64 - b[i] as f64 - c[i] as f64 - d[i] as f64) * 0.25;
            a[i] = (a[i] as f64 + diff) as f32;
            b[i] = (b[i] as f64 + diff) as f32;
            d[i] = (d[i] as f64 + diff) as f32;
        }
        let width = (T - 1) * spectral::H * channels;
        for (src, pcm) in [a, b, d].into_iter().zip(s.input.chunks_exact_mut(width)) {
            spectral::synthesise::<false>(plan, src, pcm, channels, gain);
        }
        s.input.as_ptr()
    })
}

// The encoders reduce 2049 frequency bins to 616, 186, then F. Each
// cycle alternates between T real frames and R complex transform bins.
const T: usize = 192;
const F: usize = 57;
const R: usize = T / 2 + 1;
const C: usize = 128;
// Rows are encoding depths and columns are the low, mid and high
// frequency paths. Padding applies to the leading edge of each path.
const BANDS: [[usize; 3]; 3] = [[359, 803, 887], [108, 242, 266], [33, 73, 80]];
const PAD: [[usize; 3]; 3] = [[1, 0, 4], [1, 1, 3], [1, 1, 0]];
const KERNEL: [usize; 3] = [3, 4, 16];
const STRIDE: [usize; 3] = [1, 4, 16];
const INPUT: [usize; 3] = [4, 32, 64];
const SKIP: [usize; 3] = [32, 64, 128];

enum Linear<'a> {
    Int(Packed<'a>),
    Float {
        b: &'a [f32],
        w: &'a [f32],
        k: usize,
    },
}
impl<'a> Params<'a> {
    fn linear(&mut self, k: usize, n: usize) -> Linear<'a> {
        if self.take(1)[0] == 1. {
            Linear::Int(self.packed(k, n))
        } else {
            Linear::Float {
                b: self.take(n),
                w: self.take(k * n),
                k,
            }
        }
    }
}
impl Linear<'_> {
    fn run(&self, x: &[f32]) -> Vec<f32> {
        match self {
            Self::Int(matrix) => matrix.run(x),
            Self::Float { b, w, k } => packed::floats(x, w, b, *k),
        }
    }
}
struct Norm<'a> {
    gain: &'a [f32],
    bias: &'a [f32],
}
impl<'a> Norm<'a> {
    fn new(p: &mut Params<'a>, n: usize) -> Self {
        Self {
            gain: p.take(n),
            bias: p.take(n),
        }
    }
    fn apply(&self, x: &mut [f32]) {
        let (sum, power) = x.iter().fold((0., 0.), |(s, e), &v| {
            let v = v as f64;
            (s + v, e + v * v)
        });
        let mean = sum / x.len() as f64;
        let norm = (power / x.len() as f64 - mean * mean + 1e-5).sqrt().recip() as f32;
        let n = self.bias.len();
        for row in x.chunks_exact_mut(n) {
            for ((v, g), b) in row.iter_mut().zip(self.gain).zip(self.bias) {
                *v = (*v - mean as f32) * norm * g + b;
            }
        }
    }
}
fn glu(mut y: Vec<f32>, width: usize) -> Vec<f32> {
    for i in 0..y.len() / (2 * width) {
        for k in i * width..(i + 1) * width {
            let a = k + i * width;
            y[k] = y[a] * sigmoid(y[a + width]);
        }
    }
    y.truncate(y.len() / 2);
    y
}
fn gelu(x: f32) -> f32 {
    // Abramowitz & Stegun 7.1.26
    let z = x.abs() * std::f32::consts::FRAC_1_SQRT_2;
    let t = 1. / (1. + 0.3275911 * z);
    let tail = ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t
        + 0.254829592)
        * t
        * (-z * z).exp();
    x * 0.5 * if x < 0. { tail } else { 2. - tail }
}
fn residual(p: &mut Params, block: &mut [f32], c: usize) {
    let k = c / 4;
    let norm = Norm::new(p, c);
    let first = p.linear(c * 3, 2 * k);
    let weights = p.take(k * 3);
    let bias = p.take(k);
    let second = Norm::new(p, k);
    let projection = p.linear(k, c);
    let mut temp = vec![0.; (T + 2) * c];
    let mut padded = vec![0.; (T + 2) * k];
    let mut patch = vec![0.; T * 3 * c];
    let mut dw = vec![0.; T * k];
    for row in block.chunks_exact_mut(T * c) {
        temp[c..(T + 1) * c].copy_from_slice(row);
        norm.apply(&mut temp[c..(T + 1) * c]);
        for t in 0..T {
            patch[3 * c * t..3 * c * (t + 1)].copy_from_slice(&temp[t * c..(t + 3) * c]);
        }
        let gate = glu(first.run(&patch), k);
        padded[k..(T + 1) * k].copy_from_slice(&gate);
        for t in 0..T {
            for i in 0..k {
                let j = t * k + i;
                dw[j] = bias[i]
                    + padded[j] * weights[3 * i]
                    + padded[j + k] * weights[3 * i + 1]
                    + padded[j + 2 * k] * weights[3 * i + 2];
            }
        }
        second.apply(&mut dw);
        for v in &mut dw {
            *v *= sigmoid(*v);
        }
        let y = projection.run(&dw);
        for (v, a) in row.iter_mut().zip(y) {
            *v += a;
        }
    }
}

// The decoder applies a gated fusion convolution to a duplicated
// sum of the decoder input and its matching encoder skip connection.
fn conv3(p: &mut Params, x: &[f32], c: usize, decode: bool) -> Vec<f32> {
    let width = if decode { 2 * c } else { c };
    let (layer, input) = if decode && p.0[0] == 1. {
        p.take(1);
        (Linear::Int(p.interleave(9 * width, width, c)), c)
    } else {
        (p.linear(9 * width, width), width)
    };
    let size = c * T;
    let mut y = Vec::with_capacity(x.len());
    let mut patch = vec![0.; 9 * input * T];
    for f in 0..x.len() / size {
        patch.fill(0.);
        for k in 0..3 {
            if f + k == 0 || f + k > x.len() / size {
                continue;
            }
            let row = &x[(f + k - 1) * size..(f + k) * size];
            for t in 0..T {
                for j in 0..3 {
                    if t + j == 0 || t + j > T {
                        continue;
                    }
                    let src = &row[(t + j - 1) * c..(t + j) * c];
                    let off = (t * 9 + 3 * k + j) * input;
                    patch[off..off + c].copy_from_slice(src);
                    if input > c {
                        patch[off + c..off + 2 * c].copy_from_slice(src);
                    }
                }
            }
        }
        let part = layer.run(&patch);
        if decode {
            y.extend(glu(part, c));
        } else {
            y.extend(part);
        }
    }
    y
}
fn encode(p: &mut Params, x: &[f32], stage: usize) -> (Vec<f32>, Vec<f32>) {
    let d = INPUT[stage];
    let c = SKIP[stage];
    let mut next = Vec::new();
    let mut spans = [0; 4];
    let mut first = 0;
    for band in 0..3 {
        let l = BANDS[stage][band];
        let size = KERNEL[band];
        let stride = STRIDE[band];
        let margin = PAD[stage][band];
        let layer = p.linear(d * size, c);
        let mut patch = vec![0.; d * T * size];
        for f in 0..l.div_ceil(stride) {
            for k in 0..size {
                let index = (f * stride + k).wrapping_sub(margin);
                for t in 0..T {
                    let dest = &mut patch[(t * size + k) * d..(t * size + k + 1) * d];
                    if index >= l {
                        dest.fill(0.)
                    } else {
                        let offset = ((first + index) * T + t) * d;
                        dest.copy_from_slice(&x[offset..offset + d]);
                    }
                }
            }
            next.extend(layer.run(&patch));
        }
        first += l;
        spans[band + 1] = next.len();
    }
    for b in 0..3 {
        let group = &mut next[spans[b]..spans[b + 1]];
        for _ in 0..3 - b {
            residual(p, group, c);
        }
    }
    for x in &mut next {
        *x = gelu(*x);
    }
    let y = conv3(p, &next, c, false);
    (y, next)
}
// One direction at a time. Eight independent sequences share each load of
// a recurrent weight row. The hidden state never crosses a batch boundary.
fn dual_path(p: &mut Params, x: &mut [f32], times: usize, h: usize, frequency: bool) {
    let count = if frequency { times } else { F };
    let steps = if frequency { F } else { times };
    let norm = Norm::new(p, h);
    let mut scaled = x.to_vec();
    norm.apply(&mut scaled);
    let pairs = [
        (p.packed(h, h * 4), p.packed(h, h * 4)),
        (p.packed(h, h * 4), p.packed(h, h * 4)),
    ];
    let projection = p.packed(h * 2, h);
    let index = |t: usize, s: usize| {
        if frequency {
            t * times + s
        } else {
            s * times + t
        }
    };
    let mut scratch = vec![0i16; 4 * h];
    for base in (0..count).step_by(8) {
        let batch = 8.min(count - base);
        let width = batch * h;
        let mut input = vec![0.; width * steps];
        let mut output = vec![0.; width * steps * 2];
        for t in 0..steps {
            for i in 0..batch {
                let src = index(t, base + i) * h;
                let dst = (t * batch + i) * h;
                input[dst..dst + h].copy_from_slice(&scaled[src..src + h]);
            }
        }
        for (d, (w, r)) in pairs.iter().enumerate() {
            let mut gates = w.run(&input);
            let mut hidden = vec![0.; width];
            let mut cell = vec![0.; width];
            for j in 0..steps {
                let t = if d == 0 { j } else { steps - 1 - j };
                let group = &mut gates[t * 4 * width..(t + 1) * 4 * width];
                if j > 0 {
                    r.apply::<true>(&hidden, group, &mut scratch);
                }
                for i in 0..batch {
                    let a = i * h;
                    let b = (t * width + a) * 2 + d * h;
                    let v = &group[4 * a..4 * (a + h)];
                    simd::gates(v, &mut cell[a..a + h], &mut hidden[a..a + h]);
                    output[b..b + h].copy_from_slice(&hidden[a..a + h]);
                }
            }
        }
        let delta = projection.run(&output);
        for t in 0..steps {
            for i in 0..batch {
                let dst = index(t, base + i) * h;
                let src = (t * batch + i) * h;
                for k in 0..h {
                    x[dst + k] += delta[src + k];
                }
            }
        }
    }
}
// SCNet's temporal projections are orthonormal DFTs, with conjugate
// pairs folded on the return path. Factor 192 into three 64-point
// transforms, grouped along the independent channel axis.
fn transform(x: &[f32], reverse: bool) -> Vec<f32> {
    use fourier::{zero, Plan, C as Complex};
    use simd::{load, store};
    use std::arch::wasm32::*;
    const N: usize = T / 3;
    let plan = Plan::new(N);
    let scale = f32x4_splat((T as f32).sqrt().recip());
    let roots: [(f32, f32); T] = std::array::from_fn(|i| {
        let (s, c) = (-std::f64::consts::TAU * i as f64 / T as f64).sin_cos();
        (c as f32, s as f32)
    });
    let (a, b) = if reverse {
        (R * 2 * C, T * C)
    } else {
        (T * C, R * 2 * C)
    };
    let mut y = vec![0.; F * b];
    let mut z = [[zero(); N]; 3];
    for (src, out) in x.chunks_exact(a).zip(y.chunks_exact_mut(b)) {
        for ch in (0..C).step_by(4) {
            for (p, part) in z.iter_mut().enumerate() {
                for j in 0..N {
                    let t = 3 * j + p;
                    part[plan.reverse[j]] = if reverse {
                        // Forward transform of the conjugate reconstructs the
                        // real output. Ignore DC and Nyquist imaginary parts.
                        let k = t.min(T - t) * 2 * C + ch;
                        let r = load(&src[k..]);
                        let i = load(&src[k + C..]);
                        Complex {
                            a: r,
                            b: if t == 0 || t == T / 2 {
                                f32x4_splat(0.)
                            } else if t < T / 2 {
                                f32x4_neg(i)
                            } else {
                                i
                            },
                        }
                    } else {
                        Complex {
                            a: load(&src[t * C + ch..]),
                            b: f32x4_splat(0.),
                        }
                    };
                }
                plan.fft(part);
            }
            for t in 0..(if reverse { T } else { R }) {
                let k = t % N;
                let v = z[0][k]
                    .add(z[1][k].mul(roots[t]))
                    .add(z[2][k].mul(roots[2 * t % T]));
                if reverse {
                    store(&mut out[t * C + ch..], f32x4_mul(v.a, scale));
                } else {
                    let k = t * 2 * C + ch;
                    store(&mut out[k..], f32x4_mul(v.a, scale));
                    store(
                        &mut out[k + C..],
                        if t == 0 || t == T / 2 {
                            f32x4_splat(0.)
                        } else {
                            f32x4_mul(v.b, scale)
                        },
                    );
                }
            }
        }
    }
    y
}
fn decode(p: &mut Params, x: &mut [f32], skip: &[f32], stage: usize) -> Vec<f32> {
    for (v, r) in x.iter_mut().zip(skip) {
        *v += r;
    }
    let c = SKIP[stage];
    let d = if stage == 0 { 16 } else { INPUT[stage] };
    let y = conv3(p, x, c, true);
    let mut first = 0;
    let total = BANDS[stage].iter().sum::<usize>() * T;
    let mut output = vec![0.; total * d];
    let mut pos = 0;
    for b in 0..3 {
        let n = BANDS[stage][b];
        let stride = STRIDE[b];
        let pad = PAD[stage][b];
        let k = KERNEL[b];
        let bias = p.take(d);
        let project = p.linear(c, d * k);
        let mut out = bias.repeat(n * T);
        for f in 0..n.div_ceil(stride) {
            let block = project.run(&y[first..first + T * c]);
            first += T * c;
            for j in 0..k {
                let target = (f * stride + j).wrapping_sub(pad);
                if target >= n {
                    continue;
                }
                for t in 0..T {
                    let src = (t * k + j) * d;
                    let dst = (target * T + t) * d;
                    for i in 0..d {
                        out[dst + i] += block[src + i];
                    }
                }
            }
        }
        if stage == 0 {
            // The interface uses channel-major real/imaginary pairs.
            for i in 0..n * T {
                for j in 0..d {
                    output[j * total + pos + i] = out[i * d + j];
                }
            }
        } else {
            output[pos * d..(pos + n * T) * d].copy_from_slice(&out);
        }
        pos += n * T;
    }
    output
}

fn permute(x: &[f32], channels: usize) -> Vec<f32> {
    let mut out = vec![0.; x.len()];
    let size = x.len() / channels;
    for i in 0..size {
        for c in 0..channels {
            out[i * channels + c] = x[c * size + i];
        }
    }
    out
}
#[no_mangle]
pub fn sc_step(step: usize) -> *const f32 {
    STATE.with_borrow_mut(|s| {
        // Three encoders, three dual-domain cycles of six operations, and
        // three decoders. Return between operations for progress and timeouts.
        if step == 0 {
            assert_eq!(s.input.len(), 2049 * T * 4);
            s.offset = 0;
            s.skip.clear();
            s.output = permute(&s.input, 4);
        }
        let w = &s.weights;
        let mut p = Params(&w[s.offset..]);
        if step < 3 {
            let (v, skip) = encode(&mut p, &s.output, step);
            s.output = v;
            s.skip.push(skip);
        } else if step < 21 {
            let phase = (step - 3) % 6;
            if phase == 2 || phase == 5 {
                s.output = transform(&s.output, phase == 5);
            } else {
                let (times, h) = if phase < 2 { (T, C) } else { (R, C * 2) };
                dual_path(&mut p, &mut s.output, times, h, phase % 3 == 0);
            }
        } else {
            let skip = s.skip.pop().unwrap();
            s.output = decode(&mut p, &mut s.output, &skip, 23 - step);
            if step == 23 {
                assert!(p.0.is_empty());
            }
        }
        s.offset = w.len() - p.0.len();
        s.output.as_ptr()
    })
}
