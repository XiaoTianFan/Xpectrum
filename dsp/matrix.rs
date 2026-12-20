//! Fixed-shape, row-quantized matrices shared by all three separators.
//! Each dot product accumulates in i32, with i8 weights and dynamically
//! scaled i16 activations. One eight-frame block shares each weight read.
#[cfg(target_feature = "simd128")]
use std::arch::wasm32::*;
pub struct Params<'a>(pub &'a [f32]);
pub struct Matrix<'a> {
    pub(super) gain: &'a [f32],
    pub(super) bias: &'a [f32],
    pub(super) weights: &'a [i8],
    k: usize,
}
impl<'a> Params<'a> {
    pub fn take(&mut self, n: usize) -> &'a [f32] {
        let (a, b) = self.0.split_at(n);
        self.0 = b;
        a
    }
    pub fn layer(&mut self, k: usize, n: usize) -> Matrix<'a> {
        assert_eq!(k % 8, 0);
        let gain = self.take(n);
        let bias = self.take(n);
        let w = self.take(k * n / 4);
        // Raw byte view of the owned model allocation. Bias and scale data
        // on either side of this matrix stay aligned to a float boundary.
        let weights = unsafe { std::slice::from_raw_parts(w.as_ptr().cast(), k * n) };
        Matrix {
            gain,
            bias,
            weights,
            k,
        }
    }
}

#[cfg(target_feature = "simd128")]
pub use super::simd::quantize;
#[cfg(not(target_feature = "simd128"))]
pub fn quantize(src: &[f32], dst: &mut [i16], q: f32) -> f32 {
    let peak = src.iter().fold(1e-10_f32, |m, v| m.max(v.abs()));
    let gain = q / peak;
    for (v, x) in dst.iter_mut().zip(src) {
        *v = (*x * gain).round_ties_even() as i16;
    }
    peak / q
}
#[inline(always)]
#[cfg(target_feature = "simd128")]
fn sum4(x: v128) -> i32 {
    let v = i32x4_add(x, i32x4_shuffle::<2, 3, 0, 1>(x, x));
    i32x4_extract_lane::<0>(v) + i32x4_extract_lane::<1>(v)
}
// One weight vector serves eight time steps. Keep the eight partial
// products in registers and read each weight exactly once for the group.
#[inline(never)]
#[cfg(target_feature = "simd128")]
unsafe fn block(weights: *const i8, x: *const i16, k: usize) -> [i32; 8] {
    let mut acc = [i32x4_splat(0); 8];
    let mut j = 0;
    while j < k {
        let w = i16x8_load_extend_i8x8(weights.add(j));
        for t in 0..8 {
            let v = v128_load(x.add(j + t * k).cast());
            acc[t] = i32x4_add(acc[t], i32x4_dot_i16x8(w, v));
        }
        j += 8;
    }
    acc.map(sum4)
}
#[inline(always)]
#[cfg(target_feature = "simd128")]
unsafe fn dot(weights: *const i8, x: *const i16, k: usize) -> i32 {
    let mut sum = i32x4_splat(0);
    let mut j = 0;
    while j < k {
        let w = i16x8_load_extend_i8x8(weights.add(j));
        sum = i32x4_add(sum, i32x4_dot_i16x8(w, v128_load(x.add(j).cast())));
        j += 8;
    }
    sum4(sum)
}
// Same preconditions and signed accumulator bound as the vector kernels.
#[cfg(not(target_feature = "simd128"))]
unsafe fn dot(weights: *const i8, x: *const i16, k: usize) -> i32 {
    let mut sum = 0;
    for i in 0..k {
        sum += i32::from(*weights.add(i)) * i32::from(*x.add(i));
    }
    sum
}
#[cfg(not(target_feature = "simd128"))]
unsafe fn block(weights: *const i8, x: *const i16, k: usize) -> [i32; 8] {
    std::array::from_fn(|t| dot(weights, x.add(t * k), k))
}
impl Matrix<'_> {
    // A row cannot exceed peak_activation * sum(abs(weights)), including
    // partial sums. Bounding by 128 * width wastes nearly three bits of
    // resolution on wide, sparse layers. Small layers always fit in i32.
    pub fn limit(&self) -> f32 {
        if self.k <= 512 {
            return i16::MAX as f32;
        }
        let bound = self
            .weights
            .chunks_exact(self.k)
            .map(|row| row.iter().map(|v| i32::from(v.unsigned_abs())).sum::<i32>())
            .max()
            .unwrap_or(0);
        (i32::MAX / bound.max(1)).min(i16::MAX as i32) as f32
    }

    pub fn run(&self, x: &[f32]) -> Vec<f32> {
        let k = self.k;
        let n = self.gain.len();
        assert_eq!(x.len() % k, 0);
        let frames = x.len() / k;
        let mut y = vec![0.; frames * n];
        let mut pack = vec![0i16; 8 * k];
        let limit = self.limit();
        for base in (0..frames).step_by(8) {
            let steps = 8.min(frames - base);
            let mut scales = [0f32; 8];
            for t in 0..steps {
                scales[t] = quantize(
                    &x[(base + t) * k..(base + t + 1) * k],
                    &mut pack[t * k..(t + 1) * k],
                    limit,
                );
            }
            for i in 0..n {
                // Weight matrix is n x k, pack is 8 x k and k is a multiple of 8.
                let sums = unsafe { block(self.weights.as_ptr().add(i * k), pack.as_ptr(), k) };
                let a = self.gain[i];
                let b = self.bias[i];
                for t in 0..steps {
                    y[(base + t) * n + i] = sums[t] as f32 * (scales[t] * a) + b;
                }
            }
        }
        y
    }
    pub fn recurrent(&self, x: &[i16], scale: f32, gates: &mut [f32]) {
        assert_eq!(x.len(), self.k);
        for (((v, w), s), b) in gates
            .iter_mut()
            .zip(self.weights.chunks_exact(self.k))
            .zip(self.gain)
            .zip(self.bias)
        {
            let r = unsafe { dot(w.as_ptr(), x.as_ptr(), self.k) };
            *v += r as f32 * scale * s + b;
        }
    }
}
