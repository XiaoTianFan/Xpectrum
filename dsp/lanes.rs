//! Arithmetic for four independent frames on WebAssembly engines without
//! SIMD. The FFT, windows and model math are shared with the faster build.
#[allow(non_camel_case_types)]
pub type v128 = [f32; 4];

pub fn f32x4(a: f32, b: f32, c: f32, d: f32) -> v128 {
    [a, b, c, d]
}
pub fn f32x4_splat(a: f32) -> v128 {
    [a; 4]
}
pub fn f32x4_extract_lane<const L: usize>(a: v128) -> f32 {
    a[L]
}
pub fn f32x4_add(a: v128, b: v128) -> v128 {
    std::array::from_fn(|i| a[i] + b[i])
}
pub fn f32x4_sub(a: v128, b: v128) -> v128 {
    std::array::from_fn(|i| a[i] - b[i])
}
pub fn f32x4_mul(a: v128, b: v128) -> v128 {
    std::array::from_fn(|i| a[i] * b[i])
}
pub fn f32x4_neg(a: v128) -> v128 {
    a.map(|x| -x)
}
pub fn f32x4_div(a: v128, b: v128) -> v128 {
    std::array::from_fn(|i| a[i] / b[i])
}
pub fn f32x4_pmin(a: v128, b: v128) -> v128 {
    std::array::from_fn(|i| a[i].min(b[i]))
}
pub fn f32x4_pmax(a: v128, b: v128) -> v128 {
    std::array::from_fn(|i| a[i].max(b[i]))
}
