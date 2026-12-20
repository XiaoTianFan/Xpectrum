//! Vector logistic and tanh functions for the LSTM. Clamp where the output
//! is within 2e-8 of the limiting value. Compute exp(x) as 2^n exp(r)
//! with |r| <= ln(2)/2. The next Taylor term is bounded by 1.7e-7.
#[cfg(not(target_feature = "simd128"))]
use super::lanes::*;
#[cfg(target_feature = "simd128")]
use std::arch::wasm32::*;

#[inline(always)]
pub fn logistic(x: v128) -> v128 {
    let x = f32x4_pmin(f32x4_pmax(x, f32x4_splat(-18.)), f32x4_splat(18.));
    let one = f32x4_splat(1.);
    f32x4_div(one, f32x4_add(one, exp_neg(x)))
}

// exp(-x) on the bounded logits used by the gates and separator masks.
// Inputs stay within [-18, 80], so every exponent is a normal float.
#[inline(always)]
pub fn exp_neg(x: v128) -> v128 {
    let e = f32x4_mul(x, f32x4_splat(-std::f32::consts::LOG2_E));
    let round = f32x4_splat(12582912.); // 1.5 * 2^23 has unit spacing
    let biased = f32x4_add(e, round);
    let n = f32x4_sub(biased, round);
    let r = f32x4_mul(f32x4_sub(e, n), f32x4_splat(std::f32::consts::LN_2));
    // Reinterpret the low bits of the biased integer as the exponent
    // of 2^n. The clamp ensures these are normal, finite values.
    #[cfg(not(target_feature = "simd128"))]
    let scale = biased.map(|v| f32::from_bits(v.to_bits().wrapping_add(127) << 23));
    #[cfg(target_feature = "simd128")]
    let scale = i32x4_shl(i32x4_add(biased, i32x4_splat(127)), 23);
    let mut y = f32x4_splat(1. / 720.);
    for v in [1. / 120., 1. / 24., 1. / 6., 0.5, 1., 1.] {
        y = f32x4_add(f32x4_splat(v), f32x4_mul(y, r));
    }
    f32x4_mul(y, scale)
}

#[inline(always)]
pub fn tanh(x: v128) -> v128 {
    let y = logistic(f32x4_add(x, x));
    f32x4_sub(f32x4_add(y, y), f32x4_splat(1.))
}

#[inline(always)]
#[cfg(target_feature = "simd128")]
pub fn load(v: &[f32]) -> v128 {
    assert!(v.len() >= 4);
    unsafe { v128_load(v.as_ptr().cast()) }
}
#[inline(always)]
#[cfg(target_feature = "simd128")]
pub fn store(v: &mut [f32], x: v128) {
    assert!(v.len() >= 4);
    unsafe { v128_store(v.as_mut_ptr().cast(), x) }
}
#[cfg(not(target_feature = "simd128"))]
pub fn load(v: &[f32]) -> v128 {
    v[..4].try_into().unwrap()
}
#[cfg(not(target_feature = "simd128"))]
pub fn store(v: &mut [f32], x: v128) {
    v[..4].copy_from_slice(&x)
}
pub fn gates(v: &[f32], state: &mut [f32], out: &mut [f32]) {
    let h = state.len();
    for j in (0..h).step_by(4) {
        let forget = f32x4_mul(logistic(load(&v[h + j..])), load(&state[j..]));
        let add = f32x4_mul(logistic(load(&v[j..])), tanh(load(&v[2 * h + j..])));
        let value = f32x4_add(forget, add);
        store(&mut state[j..], value);
        store(
            &mut out[j..],
            f32x4_mul(tanh(value), logistic(load(&v[3 * h + j..]))),
        );
    }
}
#[cfg(target_feature = "simd128")]
pub fn quantize(src: &[f32], dst: &mut [i16]) -> f32 {
    quantize_width(src, dst, src.len())
}
#[cfg(target_feature = "simd128")]
pub fn quantize_width(src: &[f32], dst: &mut [i16], width: usize) -> f32 {
    let q = (i32::MAX as usize / 128 / width).min(32767) as f32;
    let mut peak = f32x4_splat(1e-10);
    for x in src.chunks_exact(4) {
        peak = f32x4_pmax(peak, f32x4_abs(load(x)));
    }
    let p = f32x4_pmax(peak, i32x4_shuffle::<2, 3, 0, 1>(peak, peak));
    let peak = f32x4_extract_lane::<0>(p).max(f32x4_extract_lane::<1>(p));
    let gain = f32x4_splat(q / peak);
    for (x, d) in src.chunks_exact(8).zip(dst.chunks_exact_mut(8)) {
        let f = |a| i32x4_trunc_sat_f32x4(f32x4_nearest(f32x4_mul(a, gain)));
        let v = i16x8_narrow_i32x4(f(load(x)), f(load(&x[4..])));
        unsafe { v128_store(d.as_mut_ptr().cast(), v) }
    }
    peak / q
}
