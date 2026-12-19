//! The editor's Blackman-windowed sinc converter at the model boundary.
//! Absolute positions preserve phase across overlaps and any sampling rate.
use super::STATE;
#[cfg(target_feature = "simd128")]
use std::arch::wasm32::*;
use std::f64::consts::PI;

#[derive(Default)]
pub struct Bank {
    ratio: f64,
    coefficients: Vec<Vec<f32>>,
}
fn filter(size: usize, cutoff: f64, phase: usize) -> Vec<f32> {
    let mut h = Vec::with_capacity(size * 2);
    let mut sum = 0.;
    for k in 0..size * 2 {
        let d = PI * (k as f64 - size as f64 + 1. - phase as f64 / 4096.);
        let window = 0.42 + 0.5 * (d / size as f64).cos() + 0.08 * (2. * d / size as f64).cos();
        let v = window
            * if d == 0. {
                cutoff
            } else {
                (d * cutoff).sin() / d
            };
        sum += v;
        h.push(v);
    }
    h.into_iter().map(|v| (v / sum) as f32).collect()
}

#[cfg(not(target_feature = "simd128"))]
fn dot(x: &[f32], h: &[f32]) -> f32 {
    x.iter().zip(h).map(|(a, b)| a * b).sum()
}

#[cfg(target_feature = "simd128")]
fn dot(x: &[f32], h: &[f32]) -> f32 {
    assert_eq!(x.len(), h.len());
    let mut sums = [f32x4_splat(0.); 4];
    let mut i = 0;
    while i + 16 <= x.len() {
        for k in 0..4 {
            let j = i + 4 * k;
            // Both slices have at least sixteen remaining values.
            unsafe {
                let a = v128_load(x.as_ptr().add(j).cast());
                let b = v128_load(h.as_ptr().add(j).cast());
                sums[k] = f32x4_add(sums[k], f32x4_mul(a, b));
            }
        }
        i += 16;
    }
    let v = f32x4_add(f32x4_add(sums[0], sums[1]), f32x4_add(sums[2], sums[3]));
    let acc = f32x4_add(v, i32x4_shuffle::<2, 3, 0, 1>(v, v));
    let mut sum = f32x4_extract_lane::<0>(acc) + f32x4_extract_lane::<1>(acc);
    for k in i..x.len() {
        sum += x[k] * h[k];
    }
    sum
}

#[no_mangle]
pub fn resample(
    ratio: f64,
    channels: usize,
    start: i32,
    offset: usize,
    count: usize,
) -> *const f32 {
    STATE.with_borrow_mut(|s| {
        let len = s.input.len() / channels;
        let bank = &mut s.banks[usize::from(ratio > 1.)];
        if bank.ratio != ratio {
            bank.ratio = ratio;
            bank.coefficients = vec![vec![]; 4097];
        }
        let size = (48. * ratio.max(1.)).ceil() as usize;
        let cutoff = 0.95 / ratio.max(1.);
        s.output.resize(count * channels, 0.);
        for i in 0..count {
            let at = (offset + i) as f64 * ratio - start as f64;
            let base = at.floor();
            let phase = ((at - base) * 4096.).round() as usize;
            let h = &mut bank.coefficients[phase];
            if h.is_empty() {
                *h = filter(size, cutoff, phase);
            }
            let first = base as i32 - size as i32 + 1;
            let a = first.max(0) as usize;
            let skip = (-first).max(0) as usize;
            let n = (h.len() - skip).min(len - a);
            for c in 0..channels {
                let src = c * len + a;
                s.output[c * count + i] = dot(&s.input[src..src + n], &h[skip..skip + n]);
            }
        }
        s.output.as_ptr()
    })
}
