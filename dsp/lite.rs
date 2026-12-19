//! Lite runs at the recording's sample rate. Use a single complex transform
//! for mid + i*side, four frames at a time. The three predicted stereo pairs
//! share the same phase and masks. Other is the residual in the editor.
#[cfg(not(target_feature = "simd128"))]
use super::lanes::*;
use super::{network, Params, STATE};
#[cfg(target_feature = "simd128")]
use std::arch::wasm32::*;

const B: usize = 112;

// Native bin boundaries at 44.1 kHz, N=2048. Linear bass, logarithmic
// treble. Keep the trained band frequencies when the source rate changes.
const EDGES: [usize; B + 1] = [
    0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25,
    26, 27, 28, 30, 31, 32, 34, 35, 37, 38, 40, 42, 44, 45, 47, 49, 52, 54, 56, 59, 61, 64, 67, 70,
    73, 76, 79, 83, 86, 90, 94, 98, 102, 107, 111, 116, 121, 127, 132, 138, 144, 150, 157, 164,
    171, 178, 186, 194, 202, 211, 220, 230, 240, 251, 262, 273, 285, 297, 310, 324, 338, 353, 368,
    384, 401, 418, 436, 456, 475, 496, 518, 540, 564, 588, 614, 641, 669, 698, 728, 760, 793, 828,
    864, 902, 941, 982, 1025,
];

use super::fourier::{lanes, power, zero, Plan, C};
fn band_edges(n: usize, rate: f64) -> [usize; B + 1] {
    let factor = 44100. / rate * n as f64 / 2048.;
    EDGES.map(|bin| ((bin as f64 * factor).round() as usize).min(n / 2 + 1))
}
#[cfg(target_feature = "simd128")]
fn transpose(a: v128, b: v128, c: v128, d: v128) -> [v128; 4] {
    let ab = i32x4_shuffle::<0, 4, 1, 5>(a, b);
    let cd = i32x4_shuffle::<0, 4, 1, 5>(c, d);
    let ab2 = i32x4_shuffle::<2, 6, 3, 7>(a, b);
    let cd2 = i32x4_shuffle::<2, 6, 3, 7>(c, d);
    [
        i32x4_shuffle::<0, 1, 4, 5>(ab, cd),
        i32x4_shuffle::<2, 3, 6, 7>(ab, cd),
        i32x4_shuffle::<0, 1, 4, 5>(ab2, cd2),
        i32x4_shuffle::<2, 3, 6, 7>(ab2, cd2),
    ]
}
#[cfg(not(target_feature = "simd128"))]
fn transpose(a: v128, b: v128, c: v128, d: v128) -> [v128; 4] {
    std::array::from_fn(|i| [a[i], b[i], c[i], d[i]])
}
use super::simd::{load, store};
fn add(x: &mut [f32], val: v128) {
    let sum = f32x4_add(load(x), val);
    store(x, sum)
}
impl Plan {
    fn analyse(
        &self,
        edges: &[usize; B + 1],
        left: &[f32],
        right: &[f32],
        x: &mut [C],
        features: &mut [f32],
    ) {
        let hop = self.n / 2;
        for j in 0..self.n {
            let read = |p: &[f32]| f32x4(p[j], p[j + hop], p[j + 2 * hop], p[j + 3 * hop]);
            let l = read(left);
            let r = read(right);
            let win = f32x4_splat(self.window[j] * 0.5);
            x[self.reverse[j]] = C {
                a: f32x4_mul(f32x4_add(l, r), win),
                b: f32x4_mul(f32x4_sub(l, r), win),
            };
        }
        self.fft(x);
        for band in 0..B {
            let mut total = f32x4_splat(0.);
            let mut side = total;
            for k in edges[band]..edges[band + 1] {
                let v = x[k];
                let w = x[(self.n - k) % self.n];
                total = f32x4_add(total, f32x4_add(power(v.a, v.b), power(w.a, w.b)));
                side = f32x4_add(side, power(f32x4_sub(v.a, w.a), f32x4_add(v.b, w.b)));
            }
            let a = lanes(total);
            let b = lanes(side);
            for (j, f) in features.chunks_exact_mut(B * 2).enumerate() {
                f[band] = 0.5 * a[j];
                f[band + B] = 0.25 * b[j];
            }
        }
    }
    fn render(
        &self,
        edges: &[usize; B + 1],
        x: &[C],
        y: &mut [C],
        masks: &[f32],
        output: &mut [f32],
        length: usize,
        first: usize,
    ) {
        let hop = self.n / 2;
        for b in 0..B {
            let level = |t: usize| masks[t * B * 4 + b];
            let gain = f32x4(level(0), level(1), level(2), level(3));
            for k in edges[b]..edges[b + 1] {
                let apply = |v: C| C {
                    a: f32x4_mul(v.a, gain),
                    b: f32x4_neg(f32x4_mul(v.b, gain)),
                };
                y[self.reverse[k]] = apply(x[k]);
                if k != 0 && k != hop {
                    y[self.reverse[self.n - k]] = apply(x[self.n - k]);
                }
            }
        }
        // Leave out-of-band content in Other at high source rates.
        for k in edges[B]..=hop {
            y[self.reverse[k]] = zero();
            y[self.reverse[self.n - k]] = zero();
        }
        self.fft(y);
        let (left, right) = output.split_at_mut(length);
        // Convert four parallel FFT frames into contiguous groups of four
        // samples. Split at the half-window to clip only the outside hops.
        for half in 0..2 {
            let start = usize::from(first == 0 && half == 0);
            let end = 4.min(length / hop + 1 - first - half);
            for j in (half * hop..(half + 1) * hop).step_by(4) {
                let samples = &y[j..j + 4];
                let a = transpose(samples[0].a, samples[1].a, samples[2].a, samples[3].a);
                let b = transpose(samples[0].b, samples[1].b, samples[2].b, samples[3].b);
                let win = f32x4_mul(load(&self.window[j..]), f32x4_splat(1. / self.n as f32));
                for t in start..end {
                    let pos = (first + t) * hop + j - hop;
                    // Conjugation of the inverse transform negates the side component.
                    add(&mut left[pos..], f32x4_mul(f32x4_sub(a[t], b[t]), win));
                    if !right.is_empty() {
                        add(&mut right[pos..], f32x4_mul(f32x4_add(a[t], b[t]), win));
                    }
                }
            }
        }
    }
}

fn pad(x: &[f32], hop: usize) -> Vec<f32> {
    let mut out = vec![0.; x.len() + 5 * hop];
    out[hop..hop + x.len()].copy_from_slice(x);
    for j in 0..hop {
        out[j] = x[hop - j];
        out[x.len() + hop + j] = x[x.len() - 2 - j];
    }
    out
}

#[no_mangle]
pub fn lite(hop: usize, rate: f64, channels: usize) -> *const f32 {
    STATE.with_borrow_mut(|s| {
        let n = hop * 2;
        let plan = s.plan.get_or_insert_with(|| Plan::new(n));
        assert_eq!(plan.n, n);
        let edges = band_edges(n, rate);
        assert!(channels == 1 || channels == 2);
        let length = s.input.len() / channels;
        assert!(length % hop == 0 && length >= 4 * hop);
        let frames = length / hop + 1;
        let padded = frames.next_multiple_of(4);
        let left = pad(&s.input[..length], hop);
        let right = if channels == 2 {
            Some(pad(&s.input[length..], hop))
        } else {
            None
        };
        let spectrum = &mut s.spectrum;
        spectrum.resize(padded / 4 * n, zero());
        let mut x = vec![0.; frames * 2 * B];
        for (g, block) in spectrum.chunks_exact_mut(n).enumerate() {
            let a = g * 4 * hop;
            plan.analyse(
                &edges,
                &left[a..],
                &right.as_ref().unwrap_or(&left)[a..],
                block,
                &mut x[g * 8 * B..((g + 1) * 8 * B).min(frames * 2 * B)],
            );
        }
        let total = x
            .chunks_exact(2 * B)
            .map(|f| f[..B].iter().sum::<f32>())
            .sum::<f32>();
        let norm = (total / frames as f32).max(1e-12);
        for f in x.chunks_exact_mut(2 * B) {
            for k in 0..B {
                let e = f[k];
                f[k] = (1. + e * 1e5 / norm).ln() * 0.5 - 2.15;
                f[k + B] = (f[k + B] / (e + norm * 1e-7)).sqrt() * 3. - 1.;
            }
        }
        let mut p = Params(&s.weights[0]);
        let mut masks = network(&mut p, &x, 2 * B, 144, 64, 1, 4 * B);
        for frame in masks.chunks_exact_mut(4 * B) {
            for k in 0..B {
                let max = (0..4)
                    .map(|j| frame[j * B + k])
                    .fold(f32::NEG_INFINITY, f32::max);
                let mut sum = 0.;
                for j in 0..4 {
                    let v = &mut frame[j * B + k];
                    *v = (*v - max).exp();
                    sum += *v;
                }
                for j in 0..4 {
                    frame[j * B + k] /= sum;
                }
            }
        }
        masks.resize(padded * 4 * B, 0.);
        let size = s.input.len();
        s.output.clear();
        s.output.resize(3 * size, 0.);
        let mut tmp = vec![zero(); n];
        for (g, block) in spectrum.chunks_exact(n).enumerate() {
            for (i, stem) in [0, 1, 3].into_iter().enumerate() {
                plan.render(
                    &edges,
                    block,
                    &mut tmp,
                    &masks[g * 16 * B + stem * B..],
                    &mut s.output[i * size..(i + 1) * size],
                    length,
                    g * 4,
                );
            }
        }
        s.output.as_ptr()
    })
}
