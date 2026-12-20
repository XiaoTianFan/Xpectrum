//! Dense SCNet projections. Interleave pairs of input coefficients from
//! eight output rows. Each lane accumulates one complete output with no
//! horizontal reduction. The same weights serve four frames at a time.
use super::{matrix::Params, simd::quantize_width};
use std::arch::wasm32::*;

const ROWS: usize = 8;
const BATCH: usize = 4;
pub struct Packed<'a> {
    gain: &'a [f32],
    bias: &'a [f32],
    weights: Vec<i16>,
    k: usize,
    original: usize,
}

impl<'a> Params<'a> {
    pub fn packed(&mut self, k: usize, n: usize) -> Packed<'a> {
        self.interleave(k, n, 0)
    }
    pub fn interleave(&mut self, original: usize, n: usize, duplicate: usize) -> Packed<'a> {
        let m = self.layer(original, n);
        assert_eq!(n % ROWS, 0);
        let k = if duplicate == 0 {
            original
        } else {
            assert_eq!(original % (duplicate * 2), 0);
            assert_eq!(duplicate % 8, 0);
            original / 2
        };
        let mut weights = Vec::with_capacity(n * k);
        // The decoder concatenates two identical copies of each input.
        // Collapse each pair of int8 weights to one signed 16-bit value,
        // keeping the exact accumulator and the original quantizer bound.
        for block in m.weights.chunks_exact(ROWS * original) {
            for j in (0..k).step_by(2) {
                let at = if duplicate == 0 {
                    j
                } else {
                    j + j / duplicate * duplicate
                };
                for i in 0..ROWS {
                    let p = i * original + at;
                    let w = |a: usize| i16::from(block[a]);
                    if duplicate == 0 {
                        weights.push(w(p));
                        weights.push(w(p + 1));
                    } else {
                        weights.push(w(p) + w(p + duplicate));
                        weights.push(w(p + 1) + w(p + 1 + duplicate));
                    }
                }
            }
        }
        Packed {
            gain: m.gain,
            bias: m.bias,
            weights,
            k,
            original,
        }
    }
}

#[inline(never)]
unsafe fn rows(w: *const i16, x: *const i16, k: usize) -> [[v128; 2]; BATCH] {
    let mut acc = [[i32x4_splat(0); 2]; BATCH];
    let mut j = 0;
    while j < k {
        let a = v128_load(w.add(j * ROWS).cast());
        let b = v128_load(w.add(j * ROWS + 8).cast());
        for t in 0..BATCH {
            let v = v128_load32_splat(x.add(t * k + j).cast());
            acc[t][0] = i32x4_add(acc[t][0], i32x4_dot_i16x8(v, a));
            acc[t][1] = i32x4_add(acc[t][1], i32x4_dot_i16x8(v, b));
        }
        j += 2;
    }
    acc
}
impl Packed<'_> {
    pub fn run(&self, x: &[f32]) -> Vec<f32> {
        let mut out = vec![0.; x.len() / self.k * self.gain.len()];
        let mut scratch = vec![0i16; BATCH * self.k];
        self.apply::<false>(x, &mut out, &mut scratch);
        out
    }
    pub fn apply<const ADD: bool>(&self, x: &[f32], y: &mut [f32], pack: &mut [i16]) {
        let k = self.k;
        let n = self.gain.len();
        assert!(pack.len() >= BATCH * k);
        assert_eq!(x.len() % k, 0);
        let frames = x.len() / k;
        assert_eq!(y.len(), frames * n);
        for base in (0..frames).step_by(BATCH) {
            let steps = BATCH.min(frames - base);
            let mut scales = [f32x4_splat(0.); BATCH];
            for t in 0..steps {
                scales[t] = f32x4_splat(quantize_width(
                    &x[(base + t) * k..(base + t + 1) * k],
                    &mut pack[t * k..(t + 1) * k],
                    self.original,
                ));
            }
            for i in (0..n).step_by(ROWS) {
                // Complete eight-row tiles and even k are checked at construction.
                // A partial batch may read unused zero-initialized scratch. Only
                // valid time steps are written, within the checked output shape.
                unsafe {
                    let out = rows(self.weights.as_ptr().add(i * k), pack.as_ptr(), k);
                    for j in 0..2 {
                        let idx = i + j * 4;
                        let g = v128_load(self.gain.as_ptr().add(idx).cast());
                        let b = v128_load(self.bias.as_ptr().add(idx).cast());
                        for t in 0..steps {
                            let val = f32x4_add(
                                b,
                                f32x4_mul(f32x4_convert_i32x4(out[t][j]), f32x4_mul(scales[t], g)),
                            );
                            let dest = y.as_mut_ptr().add((base + t) * n + idx).cast();
                            let value = if ADD {
                                f32x4_add(v128_load(dest), val)
                            } else {
                                val
                            };
                            v128_store(dest, value);
                        }
                    }
                }
            }
        }
    }
}

// The small, unquantized layers are column-major. Hold eight frames
// of four output channels in registers and visit inputs in model order.
#[inline(never)]
unsafe fn float_block(
    w: *const f32,
    bias: *const f32,
    x: *const f32,
    y: *mut f32,
    k: usize,
    n: usize,
) {
    let mut sums = [v128_load(bias.cast()); 8];
    for j in 0..k {
        let weights = v128_load(w.add(j * n).cast());
        for t in 0..8 {
            let v = v128_load32_splat(x.add(t * k + j).cast());
            sums[t] = f32x4_add(sums[t], f32x4_mul(v, weights));
        }
    }
    for t in 0..8 {
        v128_store(y.add(t * n).cast(), sums[t]);
    }
}
pub fn floats(x: &[f32], w: &[f32], b: &[f32], k: usize) -> Vec<f32> {
    let n = b.len();
    let frames = x.len() / k;
    assert_eq!(x.len() % k, 0);
    assert_eq!(n % 4, 0);
    assert_eq!(frames % 8, 0);
    assert_eq!(w.len(), k * n);
    let mut y = vec![0.; frames * n];
    for t in (0..frames).step_by(8) {
        for i in (0..n).step_by(4) {
            // The tile is wholly inside the checked channel and time dimensions.
            unsafe {
                float_block(
                    w.as_ptr().add(i),
                    b.as_ptr().add(i),
                    x.as_ptr().add(t * k),
                    y.as_mut_ptr().add(t * n + i),
                    k,
                    n,
                );
            }
        }
    }
    y
}
