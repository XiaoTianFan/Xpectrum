//! Streaming polyphase FIR for the Console. All addresses are stable for
//! the life of the instance. One scratch area per rate pair, shared by all
//! voices in render order. Never grow memory or allocate in the callback.
#![no_std]
use core::arch::wasm32::*;

#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    unreachable()
}

const MAX: usize = 2048;
const TAPS: usize = 12 * 192;
const PHASES: usize = 640;
const SAMPLES: usize = MAX * 12 + TAPS;
static mut INPUT: [f32; SAMPLES] = [0.; SAMPLES];
static mut OUTPUT: [f32; MAX] = [0.; MAX];
static mut FILTERS: [f32; TAPS * PHASES] = [0.; TAPS * PHASES];

#[no_mangle]
pub fn input() -> *mut f32 {
    core::ptr::addr_of_mut!(INPUT).cast()
}
#[no_mangle]
pub fn output() -> *mut f32 {
    core::ptr::addr_of_mut!(OUTPUT).cast()
}
#[no_mangle]
pub fn filters() -> *mut f32 {
    core::ptr::addr_of_mut!(FILTERS).cast()
}

// JS pads the input with zeros only at the edges of the original source.
// phase is the integer remainder at the absolute output frame. There is
// no cumulative floating-point clock error across edits, loops or seeks.
#[no_mangle]
pub unsafe fn convert(count: usize, mut phase: usize, step: usize, period: usize, taps: usize) {
    assert!(count <= MAX && taps <= TAPS && taps % 16 == 0);
    assert!(phase < period && period <= PHASES && step <= 12 * period);
    let mut pos = 0;
    for i in 0..count {
        let mut sum = [f32x4_splat(0.); 4];
        let x = input().add(pos);
        let h = filters().add(phase * taps);
        // pos <= 12 * i and phase < period. Each load lies within both
        // fixed arrays even at the final sample of the largest block.
        // Add the small tails before the main lobe to retain more low
        // bits without a second pass. The two halves meet at taps/2.
        for j in (0..taps / 2).step_by(8) {
            for k in 0..2 {
                let index = j + 4 * k;
                let mirror = taps - 4 - index;
                let a = v128_load(x.add(index).cast());
                let b = v128_load(h.add(index).cast());
                let c = v128_load(x.add(mirror).cast());
                let d = v128_load(h.add(mirror).cast());
                sum[k] = f32x4_add(sum[k], f32x4_mul(a, b));
                sum[k + 2] = f32x4_add(sum[k + 2], f32x4_mul(c, d));
            }
        }
        let v = f32x4_add(f32x4_add(sum[0], sum[1]), f32x4_add(sum[2], sum[3]));
        let pair = f32x4_add(v, i32x4_shuffle::<2, 3, 0, 1>(v, v));
        OUTPUT[i] = f32x4_extract_lane::<0>(pair) + f32x4_extract_lane::<1>(pair);
        phase += step;
        pos += phase / period;
        phase %= period;
    }
}
