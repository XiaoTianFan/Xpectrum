//! Lite runs at the recording's sample rate. Use a single complex transform
//! for mid + i*side, four frames at a time. Refine each predicted band mask with
//! the local stereo field. Other is the residual in the editor.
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
// Native FFT bins have finite width. Preserve the physical *edges*
// (halfway between adjacent centres) when projecting into the model.
// Rounding centres independently can leave entire bass inputs empty.
type Grid = [f32; B + 1];
fn band_edges(n: usize, rate: f64) -> Grid {
    let factor = 44100. / rate * n as f64 / 2048.;
    EDGES.map(|bin| {
        if bin == 0 {
            0.
        } else {
            (((bin as f64 - 0.5) * factor + 0.5) as f32).min((n / 2 + 1) as f32)
        }
    })
}
fn bins(lo: f32, hi: f32) -> impl Iterator<Item = (usize, f32)> {
    let start = lo as usize;
    let end = hi.ceil() as usize;
    let a = lo - start as f32;
    let b = end as f32 - hi;
    (start..end).map(move |k| {
        let before = if k == start { a } else { 0. };
        let after = if k + 1 == end { b } else { 0. };
        (k, 1. - (before + after))
    })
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
use super::simd::{exp_neg, load, store};
fn add(x: &mut [f32], val: v128) {
    let sum = f32x4_add(load(x), val);
    store(x, sum)
}
impl Plan {
    fn analyse(
        &self,
        edges: &Grid,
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
            for (k, wgt) in bins(edges[band], edges[band + 1]) {
                let wgt = f32x4_splat(wgt);
                let v = x[k];
                let w = x[(self.n - k) & (self.n - 1)];
                total = f32x4_add(
                    total,
                    f32x4_mul(wgt, f32x4_add(power(v.a, v.b), power(w.a, w.b))),
                );
                side = f32x4_add(
                    side,
                    f32x4_mul(wgt, power(f32x4_sub(v.a, w.a), f32x4_add(v.b, w.b))),
                );
            }
            let a = lanes(total);
            let b = lanes(side);
            for (j, f) in features.chunks_exact_mut(B * 2).enumerate() {
                f[band] = 0.5 * a[j];
                f[band + B] = 0.25 * b[j];
            }
        }
    }
    // One complex FFT packs Mid + i Side. Combining a bin with its
    // conjugate mirror applies the two real gains independently. The
    // synthesis FFT also needs conjugation for the inverse transform.
    fn render(
        &self,
        edges: &Grid,
        x: &[C],
        y: &mut [C],
        masks: &[f32],
        output: &mut [f32],
        length: usize,
        first: usize,
    ) {
        let hop = self.n / 2;
        for b in 0..B {
            let level = |off: usize| {
                let v = |t: usize| masks[t * 6 * B + off + b];
                f32x4(v(0), v(1), v(2), v(3))
            };
            let mid = level(0);
            let side = level(3 * B);
            let avg = f32x4_mul(f32x4_splat(0.5), f32x4_add(mid, side));
            let diff = f32x4_mul(f32x4_splat(0.5), f32x4_sub(mid, side));
            for (k, wgt) in bins(edges[b], edges[b + 1]) {
                let put = |out: &mut C, v: C| {
                    let a = if (k as f32) < edges[b] { *out } else { zero() };
                    out.a = f32x4_add(a.a, f32x4_mul(v.a, f32x4_splat(wgt)));
                    out.b = f32x4_add(a.b, f32x4_mul(v.b, f32x4_splat(wgt)));
                };
                let other = (self.n - k) & (self.n - 1);
                let v = x[k];
                let w = x[other];
                // Ease back to shared gain on a hard pan: separate Mid/Side
                // estimates could otherwise create sound on a silent channel.
                let sum = f32x4_add(power(v.a, v.b), power(w.a, w.b));
                let balance = f32x4_div(
                    f32x4_add(f32x4_mul(v.a, w.b), f32x4_mul(v.b, w.a)),
                    f32x4_add(f32x4_splat(1e-24), f32x4_mul(sum, f32x4_splat(0.5))),
                );
                let square = f32x4_mul(balance, balance);
                let diff = f32x4_mul(diff, f32x4_sub(f32x4_splat(1.), f32x4_mul(square, square)));
                let apply = |v: C, w: C| C {
                    a: f32x4_add(f32x4_mul(v.a, avg), f32x4_mul(w.a, diff)),
                    b: f32x4_sub(f32x4_mul(w.b, diff), f32x4_mul(v.b, avg)),
                };
                put(&mut y[self.reverse[k]], apply(v, w));
                if k != 0 && k != hop {
                    put(&mut y[self.reverse[other]], apply(w, v));
                }
            }
        }
        // Leave out-of-band content in Other at high source rates.
        for k in edges[B].ceil() as usize..=hop {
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

// One diagonal Wiener refinement in Mid/Side space. Estimate the
// side share of each part from the more confident frames of this
// section, with diagonal loading for very narrow sources. The four
// refined gains still sum to one on each axis, separately.
fn spatial_masks(power: &[f32], common: &[f32], padded: usize) -> Vec<f32> {
    let mut total = [0f32; B * 4];
    let mut side = [0f32; B * 4];
    for (v, gains) in power.chunks_exact(B * 2).zip(common.chunks_exact(B * 4)) {
        for k in 0..4 * B {
            let w = gains[k] * gains[k];
            total[k] += w * v[k % B];
            side[k] += w * v[k % B + B];
        }
    }
    for k in 0..4 * B {
        side[k] = ((side[k] + 0.005 * total[k]) / (1.01 * total[k] + 1e-18)).clamp(0., 1.);
    }
    let mut masks = vec![0.; padded * 6 * B];
    for (row, v) in masks
        .chunks_exact_mut(6 * B)
        .zip(common.chunks_exact(4 * B))
    {
        for b in 0..B {
            let mut mean = 0.;
            for i in 0..4 {
                mean += v[i * B + b] * side[i * B + b];
            }
            let p = mean.clamp(0.004, 0.996);
            for (i, j) in [0, 1, 3].into_iter().enumerate() {
                let f = side[j * B + b];
                let g = v[j * B + b];
                // Blend 3/4 of the spatial estimate with 1/4 of the common
                // gain to retain the network's estimate on uncertain bins.
                let diff = 0.75 * g * (f - mean);
                row[i * B + b] = g - diff / (1. - p);
                row[(3 + i) * B + b] = g + diff / p;
            }
        }
    }
    masks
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
        // A silent section has no energy to allocate. Clear all three
        // estimates, including when the previous section was non-silent.
        if s.input.iter().all(|&x| x == 0.) {
            s.output.clear();
            s.output.resize(s.input.len() * 3, 0.);
            return s.output.as_ptr();
        }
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
        // A small conservative smoothing of *features*, before the log
        // and width normalization. Do not filter or blur the actual audio.
        for row in x.chunks_exact_mut(2 * B) {
            for y in row.chunks_exact_mut(B) {
                let mut prev = y[0];
                for k in 0..B {
                    let next = y[(k + 1).min(B - 1)];
                    let old = y[k];
                    y[k] = old + 0.02 * (prev + next - 2. * old);
                    prev = old;
                }
            }
        }
        let total = x
            .chunks_exact(2 * B)
            .map(|f| f[..B].iter().sum::<f32>())
            .sum::<f32>();
        let norm = (total / frames as f32).max(1e-12);
        let power = x.clone();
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
            for k in (0..B).step_by(4) {
                let scores: [v128; 4] = std::array::from_fn(|s| load(&frame[s * B + k..]));
                let max = f32x4_pmax(
                    f32x4_pmax(scores[0], scores[1]),
                    f32x4_pmax(scores[2], scores[3]),
                );
                let values =
                    scores.map(|v| exp_neg(f32x4_pmin(f32x4_splat(80.), f32x4_sub(max, v))));
                let sum = f32x4_add(
                    f32x4_add(values[0], values[1]),
                    f32x4_add(values[2], values[3]),
                );
                let scale = f32x4_div(f32x4_splat(1.), sum);
                for (j, v) in values.into_iter().enumerate() {
                    store(&mut frame[j * B + k..], f32x4_mul(v, scale));
                }
            }
        }
        let masks = spatial_masks(&power, &masks, padded);
        let size = s.input.len();
        s.output.clear();
        s.output.resize(3 * size, 0.);
        let mut tmp = vec![zero(); n];
        for (g, block) in spectrum.chunks_exact(n).enumerate() {
            for i in 0..3 {
                plan.render(
                    &edges,
                    block,
                    &mut tmp,
                    &masks[g * 24 * B + i * B..],
                    &mut s.output[i * size..(i + 1) * size],
                    length,
                    g * 4,
                );
            }
        }
        s.output.as_ptr()
    })
}
