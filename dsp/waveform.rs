//! Exact min/max pairs for 128-frame groups plus the full PCM page.
//! Use an independent two-page scratch area, never the audio worklet.
#![no_std]
use core::arch::wasm32::*;

#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    unreachable()
}

const PAGE: usize = 16_384;
const STEP: usize = 128;
const GROUPS: usize = PAGE / STEP;
static mut INPUT: [f32; PAGE] = [0.; PAGE];
static mut OUTPUT: [f32; 2 * (GROUPS + 1)] = [0.; 2 * (GROUPS + 1)];

#[no_mangle]
pub fn input() -> *mut f32 {
    core::ptr::addr_of_mut!(INPUT).cast()
}

#[no_mangle]
pub fn output() -> *mut f32 {
    core::ptr::addr_of_mut!(OUTPUT).cast()
}

#[inline(always)]
fn bounds(lo: v128, hi: v128) -> (v128, v128) {
    let lo = f32x4_min(lo, i32x4_shuffle::<2, 3, 0, 1>(lo, lo));
    let hi = f32x4_max(hi, i32x4_shuffle::<2, 3, 0, 1>(hi, hi));
    (
        f32x4_min(lo, i32x4_shuffle::<1, 0, 3, 2>(lo, lo)),
        f32x4_max(hi, i32x4_shuffle::<1, 0, 3, 2>(hi, hi)),
    )
}

#[no_mangle]
pub unsafe fn peaks() {
    let mut min = f32x4_splat(f32::INFINITY);
    let mut max = f32x4_splat(f32::NEG_INFINITY);
    for i in 0..GROUPS {
        let ptr = input().add(i * STEP);
        let mut lo = f32x4_splat(f32::INFINITY);
        let mut hi = f32x4_splat(f32::NEG_INFINITY);
        // Each 128-frame group comprises 16 complete pairs of vectors.
        for j in (0..STEP).step_by(8) {
            let a = v128_load(ptr.add(j).cast());
            let b = v128_load(ptr.add(j + 4).cast());
            lo = f32x4_min(lo, f32x4_min(a, b));
            hi = f32x4_max(hi, f32x4_max(a, b));
        }
        let (low, high) = bounds(lo, hi);
        *output().add(i * 2) = f32x4_extract_lane::<0>(low);
        *output().add(i * 2 + 1) = f32x4_extract_lane::<0>(high);
        min = f32x4_min(min, low);
        max = f32x4_max(max, high);
    }
    *output().add(GROUPS * 2) = f32x4_extract_lane::<0>(min);
    *output().add(GROUPS * 2 + 1) = f32x4_extract_lane::<0>(max);
}
